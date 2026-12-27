package server

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/pibridge"
)

type syncTopicPeerIntent struct {
	owner syncTopicWireOwn
	topic string
}

type syncTopicPeerRetire struct {
	owner syncTopicWireOwn
	key   string
}

type syncTopicPeerPending struct {
	seq         uint64
	action      string
	owner       syncTopicWireOwn
	topic       string
	fingerprint string
	done        chan struct{}
	result      error
	retired     bool
}

type syncTopicPeerClient struct {
	app        *Server
	url        url.URL
	targetBase string
	peerID     string
	secret     string
	instance   string

	mu       sync.Mutex
	ws       *websocket.Conn
	writer   *syncTopicPeerWriter
	active   bool
	ready    bool
	blocked  bool
	terminal bool
	retired  bool
	epoch    string

	expectedPrior string
	fence         string
	stream        string
	control       uint64
	pending       *syncTopicPeerPending
	intents       map[string]syncTopicPeerIntent
	dirtyRetire   map[string]syncTopicPeerRetire
	batches       map[string]syncTopicWireOwn
	readySent     bool
	hadReady      bool
}

func newSyncTopicPeerClient(app *Server, target url.URL, targetBase, peerID, secret string) *syncTopicPeerClient {
	return &syncTopicPeerClient{
		app: app, url: target, targetBase: targetBase, peerID: peerID, secret: secret, instance: randomPeerToken(),
		intents: make(map[string]syncTopicPeerIntent), dirtyRetire: make(map[string]syncTopicPeerRetire),
		batches: make(map[string]syncTopicWireOwn),
	}
}

func (c *syncTopicPeerClient) run() {
	backoff := 500 * time.Millisecond
	for {
		if c.app.shuttingDown.Load() {
			return
		}
		c.mu.Lock()
		blocked := c.blocked
		c.mu.Unlock()
		if blocked {
			return
		}
		if !c.checkConfig() {
			time.Sleep(backoff)
			continue
		}
		c.mu.Lock()
		c.hadReady = false
		secret := c.secret
		c.mu.Unlock()
		err := c.connect(secret)
		c.mu.Lock()
		recovered := c.hadReady
		c.hadReady = false
		c.mu.Unlock()
		if err == nil || recovered {
			backoff = 500 * time.Millisecond
		} else if backoff < 5*time.Second {
			backoff *= 2
			if backoff > 5*time.Second {
				backoff = 5 * time.Second
			}
		}
		time.Sleep(backoff)
	}
}

// checkConfig runs before handoff, controls, ACKs, and heartbeat traffic, not
// only between connection attempts. Unreadable config pauses without retirement.
func (c *syncTopicPeerClient) checkConfig() bool {
	if c.app.configStore() == nil {
		return true
	}
	cfg, err := c.app.loadSyncConfig()
	available := err == nil && validPeerID(cfg.SyncTopicsPeerID) && validPeerSecret(cfg.SyncTopicsPeerSecret)
	c.mu.Lock()
	rotated := available && cfg.SyncTopicsPeerSecret != c.secret
	if !available || rotated {
		c.active, c.ready = false, false
	}
	if rotated {
		c.secret = cfg.SyncTopicsPeerSecret
		if c.pending != nil && c.pending.action == "register" {
			c.pending.retired = true
		}
	}
	conn := c.ws
	c.mu.Unlock()
	if rotated {
		c.applyPeerRevocation()
	}
	if !available || rotated {
		if conn != nil {
			_ = conn.Close()
		}
		return false
	}
	return true
}

func (c *syncTopicPeerClient) applyPeerRevocation() {
	c.mu.Lock()
	if c.pending != nil && c.pending.action == "register" {
		c.pending.retired = true
	}
	if c.dirtyRetire == nil {
		c.dirtyRetire = make(map[string]syncTopicPeerRetire)
	}
	for key, intent := range c.intents {
		c.dirtyRetire[intent.owner.Pane+"\x00"+intent.owner.Process] = syncTopicPeerRetire{
			owner: intent.owner, key: intent.owner.Pane + "\x00" + intent.owner.Process,
		}
		delete(c.intents, key)
	}
	c.retired = true
	c.ready = false
	c.active = false
	c.mu.Unlock()
	if c.app.bridge != nil {
		c.app.bridge.RetireSyncboardTopicBindings("peer-revoked")
	}
}

func (c *syncTopicPeerClient) connect(secret string) error {
	if !c.checkConfig() {
		return errSyncTopicPeerNotReady
	}
	dialer := websocket.Dialer{
		Subprotocols:     []string{syncTopicsPeerProtocol},
		HandshakeTimeout: syncTopicsPeerHandshakeTimeout,
	}
	header := http.Header{}
	header.Set(syncTopicsPeerHeader, c.peerID)
	header.Set(syncTopicsSecretHeader, secret)
	ws, resp, err := dialer.Dial(c.url.String(), header)
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			const refusal = `{"sync_topics":"refused","reason":"not-authorized"}`
			body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
			// A failed upgrade can expose only a bounded error-body prefix.
			// Require its declared complete length too; a truncated or chunked
			// prefix cannot prove permanent revocation.
			if readErr == nil && resp.ContentLength == int64(len(refusal)) && string(body) == refusal {
				c.applyPeerRevocation()
			}
		}
		if resp != nil {
			_ = resp.Body.Close()
		}
		c.mu.Lock()
		c.active = false
		c.ready = false
		c.mu.Unlock()
		return err
	}
	ws.SetReadLimit(syncTopicsPeerFrame)
	_ = ws.SetReadDeadline(time.Now().Add(syncTopicsPeerHandshakeTimeout))
	offerFrame, err := readPeerFrame(ws)
	if err != nil || offerFrame.Type != "offer" || offerFrame.Version != syncTopicsPeerVersion ||
		offerFrame.Epoch == "" || len(offerFrame.Epoch) > syncTopicsPeerMaxID || !validPeerState(offerFrame.State) {
		_ = ws.Close()
		return errors.New("invalid peer offer")
	}
	if !c.checkConfig() {
		_ = ws.Close()
		return errSyncTopicPeerNotReady
	}
	offer := *offerFrame
	c.mu.Lock()
	if c.epoch != offer.Epoch {
		c.epoch = offer.Epoch
		c.expectedPrior = offer.Fence
		c.fence = ""
		c.stream = ""
		c.control = 0
		c.pending = nil
		c.terminal = false
		c.retired = false
		c.ready = false
		c.readySent = false
		c.intents = make(map[string]syncTopicPeerIntent)
		c.dirtyRetire = make(map[string]syncTopicPeerRetire)
		c.batches = make(map[string]syncTopicWireOwn)
		c.mu.Unlock()
		if c.app.bridge != nil {
			c.app.bridge.SetSyncboardTopicEpoch(offer.Epoch)
		}
		c.mu.Lock()
	}
	// An empty first fence also stays frozen until the epoch changes.
	prior := c.expectedPrior
	c.mu.Unlock()
	_ = ws.SetWriteDeadline(time.Now().Add(syncTopicsPeerHandshakeTimeout))
	if err := ws.WriteJSON(syncTopicPeerFrame{
		Type: "bind", Version: syncTopicsPeerVersion, Epoch: offer.Epoch,
		Instance: c.instance, Prior: prior,
	}); err != nil {
		_ = ws.Close()
		return err
	}
	_ = ws.SetReadDeadline(time.Now().Add(syncTopicsPeerHandshakeTimeout))
	boundFrame, err := readPeerFrame(ws)
	if err != nil || boundFrame.Type != "bound" || boundFrame.Epoch != offer.Epoch ||
		boundFrame.Fence == "" || boundFrame.Stream == "" || !validPeerState(boundFrame.State) {
		_ = ws.Close()
		return errors.New("invalid peer bound")
	}
	if !c.checkConfig() {
		_ = ws.Close()
		return errSyncTopicPeerNotReady
	}
	bound := *boundFrame
	c.mu.Lock()
	writer := newSyncTopicPeerWriter(ws)
	c.ws = ws
	c.writer = writer
	c.fence = bound.Fence
	c.stream = bound.Stream
	c.active = true
	c.ready = false
	c.readySent = false
	terminalEpoch := ""
	if c.terminal || bound.State == "terminal" {
		c.exhaustControlLocked()
		// Replay the terminal control on this stream, even if it was confirmed
		// on the previous one.
		c.cancelPendingLocked()
		terminalEpoch = c.epoch
	} else if bound.Retired {
		c.retired = true
		c.intents = make(map[string]syncTopicPeerIntent)
		c.batches = make(map[string]syncTopicWireOwn)
	}
	if terminalEpoch == "" {
		pending := c.pending
		if c.retired {
			c.mu.Unlock()
			if c.app.bridge != nil {
				c.app.bridge.RetireSyncboardTopicBindingsInEpoch(bound.Epoch, "peer-retired")
			}
			c.mu.Lock()
		}
		if c.active && !c.terminal {
			if pending != nil && pending == c.pending {
				_ = c.startPendingLocked(pending)
			} else {
				terminalEpoch = c.pumpControlLocked()
			}
		}
	}
	c.mu.Unlock()
	c.finishTerminal(terminalEpoch)
	heartbeatStop, heartbeatDone := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(heartbeatDone)
		c.heartbeat(ws, heartbeatStop)
	}()
	defer func() {
		close(heartbeatStop)
		writer.close()
		<-heartbeatDone
		c.mu.Lock()
		if c.ws == ws {
			c.active = false
			c.ready = false
			c.ws = nil
			c.writer = nil
		}
		c.mu.Unlock()
	}()
	_ = ws.SetReadDeadline(time.Now().Add(syncTopicsPeerReadTimeout))
	ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(syncTopicsPeerReadTimeout)) })
	for {
		var frame syncTopicPeerFrame
		messageType, data, err := ws.ReadMessage()
		if err != nil || messageType != websocket.TextMessage || validatePeerFrameSize(data) != nil || json.Unmarshal(data, &frame) != nil {
			return errSyncTopicPeerNotReady
		}
		if !c.checkConfig() {
			return errSyncTopicPeerNotReady
		}
		switch frame.Type {
		case "result":
			c.handleResult(&frame)
		case "ready_ack":
			c.handleReadyAck(&frame)
		case "batch":
			c.handleBatch(&frame)
		case "refused":
			c.mu.Lock()
			c.blocked = true
			c.mu.Unlock()
			return errors.New("peer refused")
		default:
			return errors.New("unknown peer frame")
		}
	}
}

func (c *syncTopicPeerClient) sendReadyLocked() {
	if !c.active || c.blocked || c.ws == nil || c.ready || c.readySent || c.terminal || c.pending != nil || len(c.dirtyRetire) > 0 {
		return
	}
	c.readySent = true
	_ = c.writeLocked(syncTopicPeerFrame{
		Type: "ready", Epoch: c.epoch, Fence: c.fence, Stream: c.stream,
		Last: canonicalCounter(c.control),
	})
}

func (c *syncTopicPeerClient) handleReadyAck(frame *syncTopicPeerFrame) {
	if !c.checkConfig() {
		return
	}
	c.mu.Lock()
	last, ok := parsePeerCounter(frame.Last, true)
	if c.blocked || c.terminal || !c.active || frame.Epoch != c.epoch || frame.Fence != c.fence || frame.Stream != c.stream || !ok || last != c.control {
		c.mu.Unlock()
		return
	}
	c.ready = true
	c.readySent = false
	c.retired = false
	c.hadReady = true
	terminalEpoch := c.pumpControlLocked()
	c.mu.Unlock()
	c.finishTerminal(terminalEpoch)
}

func (c *syncTopicPeerClient) handleResult(frame *syncTopicPeerFrame) {
	if !c.checkConfig() {
		return
	}
	c.mu.Lock()
	pending := c.pending
	if c.blocked || pending == nil || frame.Epoch != c.epoch || frame.Fence != c.fence || frame.Stream != c.stream {
		c.mu.Unlock()
		return
	}
	seq, ok := parsePeerCounter(frame.Control, false)
	if !ok || seq != pending.seq || (c.terminal && frame.Result != "ok") {
		c.mu.Unlock()
		return
	}
	c.control = seq
	if c.writer != nil {
		c.writer.confirmControl(frame.Control)
	}
	c.pending = nil
	if c.terminal {
		clear(c.intents)
	} else if frame.Result == "ok" && pending.action == "register" && !pending.retired {
		c.intents[pending.ownerKey()] = syncTopicPeerIntent{owner: pending.owner, topic: pending.topic}
	}
	if frame.Result != "ok" || pending.retired {
		pending.result = errSyncTopicPeerNotReady
	}
	close(pending.done)
	terminalEpoch := c.pumpControlLocked()
	c.mu.Unlock()
	c.finishTerminal(terminalEpoch)
}

func (p *syncTopicPeerPending) ownerKey() string {
	return p.owner.Pane + "\x00" + p.owner.Process + "\x00" + p.topic
}

func (c *syncTopicPeerClient) Register(owner pibridge.SyncboardOwner, topic string) error {
	if !c.checkConfig() {
		return errSyncTopicPeerNotReady
	}
	wire := *wireOwnerFromPibridge(owner)
	c.mu.Lock()
	var pending *syncTopicPeerPending
	var fresh, exhausted bool
	prepare := func() error {
		if c.blocked || !c.active || !c.ready || c.terminal {
			return errSyncTopicPeerNotReady
		}
		key := wire.Pane + "\x00" + wire.Process + "\x00" + topic
		if intent, ok := c.intents[key]; ok {
			if intent.owner != wire {
				return errSyncTopicPeerNotReady
			}
			return nil
		}
		if len(c.intents) >= maxSyncTopicPeerIntents || len(c.dirtyRetire) > 0 {
			return errSyncTopicPeerNotReady
		}
		if c.pending != nil {
			if c.pending.action != "register" || c.pending.ownerKey() != key || c.pending.owner != wire {
				return errSyncTopicPeerNotReady
			}
			pending = c.pending
			return nil
		}
		if c.control >= math.MaxUint64-1 {
			exhausted = true
			return errSyncTopicPeerNotReady
		}
		pending = &syncTopicPeerPending{
			seq: c.control + 1, action: "register", owner: wire, topic: topic,
			done: make(chan struct{}),
		}
		pending.fingerprint = peerControlFingerprint(&syncTopicPeerFrame{
			Action: pending.action, Owner: &pending.owner, Topic: pending.topic,
		})
		c.pending = pending
		c.readySent = false
		fresh = true
		return nil
	}
	var err error
	if c.app.bridge == nil {
		err = prepare()
	} else {
		// Pin the native binding through intent selection or control staging.
		// Enqueue frames only after the bridge releases its admission locks.
		err = c.app.bridge.WithSyncboardTopicOwners([]pibridge.SyncboardOwner{owner}, c.epoch, func(valid []pibridge.SyncboardOwner) error {
			if len(valid) != 1 {
				return pibridge.ErrTopicUnavailable
			}
			return prepare()
		})
	}
	if exhausted {
		terminalEpoch := c.exhaustControlLocked()
		c.mu.Unlock()
		c.finishTerminal(terminalEpoch)
		return err
	}
	if err != nil || pending == nil {
		c.mu.Unlock()
		return err
	}
	if !fresh {
		c.mu.Unlock()
		return waitPeerResult(pending)
	}
	err = c.startPendingLocked(pending)
	if err != nil {
		c.pending = nil
	}
	c.mu.Unlock()
	if err != nil {
		return errSyncTopicPeerNotReady
	}
	return waitPeerResult(pending)
}

func waitPeerResult(pending *syncTopicPeerPending) error {
	select {
	case <-pending.done:
		return pending.result
	case <-time.After(syncTopicsPeerControlTimeout):
		return errSyncTopicPeerNotReady
	}
}

func (c *syncTopicPeerClient) writePendingLocked(pending *syncTopicPeerPending) error {
	var owner *syncTopicWireOwn
	if pending.action != "retire_cohort" {
		owner = &pending.owner
	}
	return c.writeLocked(syncTopicPeerFrame{
		Type: "control", Epoch: c.epoch, Fence: c.fence, Stream: c.stream,
		Control: canonicalCounter(pending.seq), Action: pending.action,
		Owner: owner, Topic: pending.topic,
	})
}

// Each stream starts its own retry budget, including for retained controls.
func (c *syncTopicPeerClient) startPendingLocked(pending *syncTopicPeerPending) error {
	if err := c.writePendingLocked(pending); err != nil {
		return err
	}
	go c.retryPending(c.writer, pending, syncTopicsPeerControlTimeout)
	return nil
}

func (c *syncTopicPeerClient) retryPending(writer *syncTopicPeerWriter, pending *syncTopicPeerPending, timeout time.Duration) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-pending.done:
		return
	case <-writer.done:
		return
	case <-timer.C:
	}
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		if !c.checkConfig() {
			return
		}
		c.mu.Lock()
		if c.writer != writer || c.pending != pending || !c.active {
			c.mu.Unlock()
			return
		}
		err := c.writePendingLocked(pending)
		c.mu.Unlock()
		if err != nil {
			return
		}
		select {
		case <-pending.done:
			return
		case <-writer.done:
			return
		case <-ticker.C:
		}
	}
}

func (c *syncTopicPeerClient) RetireOwner(owner pibridge.SyncboardOwner, epoch string) {
	_ = c.checkConfig()
	wire := *wireOwnerFromPibridge(owner)
	key := wire.Pane + "\x00" + wire.Process
	c.mu.Lock()
	var terminalEpoch string
	defer func() {
		c.mu.Unlock()
		c.finishTerminal(terminalEpoch)
	}()
	if c.epoch == "" || epoch != c.epoch || c.terminal {
		return
	}
	if c.pending != nil && c.pending.action == "register" && c.pending.owner == wire {
		c.pending.retired = true
	}
	for id, owner := range c.batches {
		if owner == wire {
			delete(c.batches, id)
		}
	}
	for intentKey, intent := range c.intents {
		if intent.owner == wire {
			delete(c.intents, intentKey)
		}
	}
	if previous, ok := c.dirtyRetire[key]; ok && previous.owner.Generation > wire.Generation {
		return
	}
	if _, exists := c.dirtyRetire[key]; !exists && len(c.dirtyRetire) >= maxSyncTopicPeerIntents {
		terminalEpoch = c.exhaustControlLocked()
		return
	}
	c.dirtyRetire[key] = syncTopicPeerRetire{owner: wire, key: key}
	terminalEpoch = c.pumpControlLocked()
}

func (c *syncTopicPeerClient) pumpControlLocked() string {
	if !c.active || c.terminal || c.pending != nil || len(c.dirtyRetire) == 0 {
		c.sendReadyLocked()
		return ""
	}
	if c.control >= math.MaxUint64-1 {
		return c.exhaustControlLocked()
	}
	keys := make([]string, 0, len(c.dirtyRetire))
	for key := range c.dirtyRetire {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	item := c.dirtyRetire[keys[0]]
	delete(c.dirtyRetire, keys[0])
	pending := &syncTopicPeerPending{
		seq: c.control + 1, action: "retire_owner", owner: item.owner,
		done: make(chan struct{}),
	}
	c.pending = pending
	c.readySent = false
	if err := c.startPendingLocked(pending); err != nil {
		c.pending = nil
		c.dirtyRetire[keys[0]] = item
	}
	return ""
}

func (c *syncTopicPeerClient) cancelPendingLocked() {
	if pending := c.pending; pending != nil {
		if c.writer != nil {
			c.writer.confirmControl(canonicalCounter(pending.seq))
		}
		pending.result = errSyncTopicPeerNotReady
		close(pending.done)
		c.pending = nil
	}
}

func (c *syncTopicPeerClient) exhaustControlLocked() string {
	if c.terminal {
		return ""
	}
	c.terminal = true
	c.ready = false
	c.readySent = false
	c.control = math.MaxUint64
	c.cancelPendingLocked()
	clear(c.dirtyRetire)
	clear(c.batches)
	return c.epoch
}

// Fence before sending the final control. The native callback can take c.mu.
func (c *syncTopicPeerClient) finishTerminal(epoch string) {
	if epoch == "" {
		return
	}
	if c.app.bridge != nil {
		c.app.bridge.RetireSyncboardTopicBindingsInEpoch(epoch, "peer-control-exhausted")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.terminal || !c.active || c.blocked || c.epoch != epoch || c.pending != nil {
		return
	}
	c.pending = &syncTopicPeerPending{seq: math.MaxUint64, action: "retire_cohort", done: make(chan struct{})}
	_ = c.startPendingLocked(c.pending)
}

func (c *syncTopicPeerClient) Ack(owner pibridge.SyncboardOwner, epoch string, seq uint64, batchID string) bool {
	if !c.checkConfig() {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.active || !c.ready || c.epoch != epoch {
		return false
	}
	stored, ok := c.batches[batchID]
	if !ok || stored.Pane != owner.PaneID || stored.Process != owner.ProcessID ||
		stored.Generation != owner.Generation || stored.RuntimeID != owner.RuntimeID ||
		stored.SessionID != owner.SessionID {
		return false
	}
	wire := wireOwnerFromPibridge(owner)
	if err := c.writeLocked(syncTopicPeerFrame{
		Type: "ack", Epoch: c.epoch, Fence: c.fence, Stream: c.stream,
		Owner: wire, BatchID: batchID, Seq: canonicalCounter(seq),
	}); err != nil {
		return false
	}
	delete(c.batches, batchID)
	return true
}

func (c *syncTopicPeerClient) handleBatch(frame *syncTopicPeerFrame) {
	if !c.checkConfig() {
		return
	}
	c.mu.Lock()
	if !c.active || !c.ready || c.epoch != frame.Epoch || c.fence != frame.Fence || c.stream != frame.Stream ||
		frame.Owner == nil || !validPeerOwner(frame.Owner) || !validPeerTopic(frame.Topic) ||
		!validPeerID(frame.BatchID) {
		c.mu.Unlock()
		return
	}
	seq, ok := parsePeerCounter(frame.Seq, false)
	if !ok {
		c.mu.Unlock()
		return
	}
	// Retrying a charged head needs no new slot. Never reassign its ACK
	// route to a different owner.
	if owner, exists := c.batches[frame.BatchID]; exists {
		if owner != *frame.Owner {
			c.mu.Unlock()
			return
		}
	} else if len(c.batches) >= maxSyncTopicPeerBatches {
		c.mu.Unlock()
		return
	}
	value, err := base64.StdEncoding.DecodeString(frame.Value)
	if err != nil || len(value) > syncTopicsPeerMaxValue {
		c.mu.Unlock()
		return
	}
	owner := *frame.Owner
	batchID := frame.BatchID
	c.batches[batchID] = owner
	epoch := c.epoch
	c.mu.Unlock()
	err = c.app.bridge.SendSyncboardTopic(pibridge.SyncboardTopicPush{
		Owner: pibridge.SyncboardOwner{
			PaneID: owner.Pane, ProcessID: owner.Process, RuntimeID: owner.RuntimeID,
			SessionID: owner.SessionID, Generation: owner.Generation,
		},
		Seq: seq, Topic: frame.Topic, Epoch: epoch, Value: value, BatchID: batchID,
		UpdatedAt: time.Now().UnixMilli(),
	})
	if err != nil {
		c.mu.Lock()
		delete(c.batches, batchID)
		c.mu.Unlock()
	}
}

func (c *syncTopicPeerClient) heartbeat(ws *websocket.Conn, stop <-chan struct{}) {
	ticker := time.NewTicker(syncTopicsPeerPingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			if !c.checkConfig() {
				return
			}
			if err := ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(syncTopicsPeerControlTimeout)); err != nil {
				_ = ws.Close()
				return
			}
		}
	}
}

func (c *syncTopicPeerClient) writeLocked(frame syncTopicPeerFrame) error {
	if c.blocked || c.writer == nil {
		return errSyncTopicPeerNotReady
	}
	err := c.writer.enqueue(frame)
	if err != nil {
		// All follower frames are recoverable controls or ACKs. Closing a
		// saturated stream prevents a lost ready/control from wedging it;
		// retained intents and coordinator reservations survive reconnect.
		_ = c.ws.Close()
	}
	return err
}
