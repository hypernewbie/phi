package server

import (
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/piapp"
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"github.com/hypernewbie/phi/pkg/pty"
	"github.com/hypernewbie/phi/pkg/ws"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
)

type syncTopicNativeFixture struct {
	stream pibridgepb.Integration_ConnectClient
	owner  pibridge.SyncboardOwner
}

func startSyncTopicNative(t *testing.T, app *Server) syncTopicNativeFixture {
	t.Helper()
	startSyncTopicNativeBridge(t, app)
	app.bridge.SetSyncboardTopicEpoch(app.syncTopics.epoch)
	app.bridge.SetSyncboardTopicRetireHandler(app.retireSyncTopicOwner)
	return provisionSyncTopicNative(t, app, "pane")
}

func startSyncTopicNativeBridge(t *testing.T, app *Server) {
	t.Helper()
	app.hub = ws.NewHub(0)
	app.bridge = piapp.StartBridge(app.hub, func() ([]byte, error) { return []byte("test runtime"), nil }, "0.0.0-test", nil)
	if app.bridge == nil {
		t.Fatal("bridge did not start")
	}
	t.Cleanup(app.bridge.Stop)
}

func provisionSyncTopicNative(t *testing.T, app *Server, pane string) syncTopicNativeFixture {
	t.Helper()
	env, _, managed := app.bridge.Provision(pane, true)
	if !managed {
		t.Fatal("pane was not managed")
	}
	app.bridge.Complete(&pty.PTYInstance{ID: pane})
	socket := strings.TrimPrefix(env["PHI_PI_BRIDGE_ENDPOINT"], "unix:")
	conn, err := grpc.NewClient("passthrough:///unused",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	owner := pibridge.SyncboardOwner{
		PaneID: pane, ProcessID: env["PHI_PI_BRIDGE_PROCESS_ID"], Generation: 1,
		RuntimeID: "runtime", SessionID: "session",
	}
	md := metadata.Pairs("phi-pi-pane", owner.PaneID, "phi-pi-process", owner.ProcessID, "phi-pi-token", env["PHI_PI_BRIDGE_TOKEN"])
	ctx, cancel := context.WithTimeout(metadata.NewOutgoingContext(context.Background(), md), 10*time.Second)
	t.Cleanup(cancel)
	stream, err := pibridgepb.NewIntegrationClient(conn).Connect(ctx)
	if err != nil {
		t.Fatal("native stream did not connect")
	}
	native := syncTopicNativeFixture{stream: stream, owner: owner}
	native.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_Hello{Hello: &pibridgepb.Hello{
		ProtocolVersion: 1, RuntimeId: owner.RuntimeID, SessionId: owner.SessionID,
		Capabilities: []string{pibridge.CapabilityLifecycle, pibridge.CapabilitySyncboard, pibridge.CapabilitySyncboardTopics},
		CurrentState: &pibridgepb.StateSnapshot{State: pibridgepb.LogicalState_LOGICAL_STATE_IDLE, SessionId: owner.SessionID},
	}}})
	if _, err := stream.Recv(); err != nil {
		t.Fatal("native hello was not accepted")
	}
	return native
}

func (n syncTopicNativeFixture) send(t *testing.T, frame *pibridgepb.PiToPhi) {
	t.Helper()
	frame.PaneId, frame.ProcessId, frame.RuntimeGeneration = n.owner.PaneID, n.owner.ProcessID, n.owner.Generation
	if err := n.stream.Send(frame); err != nil {
		t.Fatal("native send failed")
	}
}

func (n syncTopicNativeFixture) subscribe(t *testing.T, id string) *pibridgepb.SyncboardResponse {
	t.Helper()
	n.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_SyncboardRequest{SyncboardRequest: &pibridgepb.SyncboardRequest{
		RequestId: id, Operation: pibridgepb.SyncboardOperation_SYNCBOARD_OPERATION_SUBSCRIBE, Key: "alerts",
	}}})
	for {
		frame, err := n.stream.Recv()
		if err != nil {
			t.Fatal("native subscribe response was not received")
		}
		if response := frame.GetSyncboardResponse(); response != nil && response.GetRequestId() == id {
			return response
		}
	}
}

func (n syncTopicNativeFixture) assertFenced(t *testing.T, app *Server, binding *pibridgepb.SyncboardResponse) {
	t.Helper()
	n.assertFencedFor(t, app, binding, "peer-config-changed")
}

func (n syncTopicNativeFixture) assertFencedFor(t *testing.T, app *Server, binding *pibridgepb.SyncboardResponse, reason string) {
	t.Helper()
	for {
		frame, err := n.stream.Recv()
		if err != nil {
			t.Fatal("native retirement marker was not received")
		}
		if marker := frame.GetSyncboardTopicRetired(); marker != nil {
			if marker.GetReason() != reason || marker.GetRetiredEpoch() != binding.GetCoordinatorEpoch() || marker.GetThroughBindingSeq() < binding.GetTopicBindingSeq() {
				t.Fatal("native marker did not fence the captured binding")
			}
			break
		}
	}
	if err := app.bridge.WithSyncboardTopicOwners([]pibridge.SyncboardOwner{n.owner}, binding.GetCoordinatorEpoch(), func(valid []pibridge.SyncboardOwner) error {
		if len(valid) != 0 {
			t.Error("native generation remained eligible after its authority fence")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSyncTopicSupersededSubscribeCannotReportSuccess(t *testing.T) {
	withTempConfig(t)
	app := testServer
	native := startSyncTopicNative(t, app)
	app.bridge.SetSyncboardTopicSubscriber(func(pibridge.SyncboardOwner, string) error {
		// The registration completed, but its result has not reached the writer.
		app.bridge.SetSyncboardTopicEpoch("replacement")
		return nil
	})
	native.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_SyncboardRequest{SyncboardRequest: &pibridgepb.SyncboardRequest{
		RequestId: "1", Operation: pibridgepb.SyncboardOperation_SYNCBOARD_OPERATION_SUBSCRIBE, Key: "alerts",
	}}})
	frame, err := native.stream.Recv()
	if err != nil || frame.GetSyncboardTopicRetired().GetThroughBindingSeq() != 1 {
		t.Fatal("missing retirement marker before the superseded result")
	}
	frame, err = native.stream.Recv()
	result := frame.GetSyncboardResponse()
	if err != nil || result.GetRequestId() != "1" || result.GetOutcome() != pibridgepb.SyncboardOutcome_SYNCBOARD_OUTCOME_UNKNOWN ||
		result.GetHttpStatus() != 0 || result.GetCoordinatorEpoch() != "" || result.GetTopicBindingSeq() != 0 || len(result.GetBodyJson()) != 0 {
		t.Fatal("superseded subscribe did not return an unbound unknown outcome")
	}
	fresh := native.subscribe(t, "2")
	if fresh.GetHttpStatus() != 200 || fresh.GetCoordinatorEpoch() != "replacement" || fresh.GetTopicBindingSeq() != 2 {
		t.Fatal("unchanged owner could not explicitly subscribe in the new epoch")
	}
}

func TestSyncTopicLiveRoleChangeFencesNativeBinding(t *testing.T) {
	withTempConfig(t)
	app := testServer
	if _, err := app.loadSyncConfig(); err != nil {
		t.Fatal(err)
	}
	native := startSyncTopicNative(t, app)
	app.bridge.SetSyncboardTopicSubscriber(func(owner pibridge.SyncboardOwner, topic string) error {
		app.syncMu.Lock()
		defer app.syncMu.Unlock()
		return app.syncTopics.subscribeLocked(syncTopicOwnerFromBridge(owner), topic)
	})
	binding := native.subscribe(t, "1")
	if binding.GetHttpStatus() != 200 || binding.GetTopicBindingSeq() == 0 || binding.GetCoordinatorEpoch() != app.syncTopics.epoch {
		t.Fatal("native subscription was not bound to the coordinator epoch")
	}
	app.syncMu.Lock()
	queued, err := app.syncTopics.admitPostLocked("alerts", "retained", time.Now())
	app.syncMu.Unlock()
	if err != nil || !queued {
		t.Fatal("native batch was not reserved")
	}
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncCoordinator = "http://replacement.invalid"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := app.loadSyncConfig(); err == nil {
		t.Fatal("live role change was not refused")
	}
	native.assertFenced(t, app, binding)
	app.syncMu.RLock()
	_, subs, batches := app.syncTopics.statsLocked()
	app.syncMu.RUnlock()
	if subs != 0 || batches != 0 {
		t.Fatal("native retirement did not cancel its local topic reservations")
	}
}
