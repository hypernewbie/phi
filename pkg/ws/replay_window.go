package ws

import "time"

// replayWindow is the RAM-only retained-output authority for one pane.
//
// It holds at most capBytes of recent output plus the resize markers that
// order that output. Nothing here touches disk: a restart loses the
// window, which is the accepted contract.
//
// Positions are absolute byte sequences over the pane lifetime. Head is
// the count of bytes ever admitted; a retained byte at position p lives
// in the ring at p-floor(). Both floors only move forward.
type replayWindow struct {
	ring *RingBuffer

	// head is one past the newest admitted byte.
	head uint64

	// resizes holds retained markers in ascending AtSeq order. Marker
	// absolute ordinals are 1-based: resizes[0] has ordinal floorOrd+1.
	resizes []ResizeMarker

	// floorOrd counts markers dropped from the front. Any marker still
	// in resizes has an ordinal above it.
	floorOrd uint64

	// metaFloor is the first byte whose geometry is still certified. It
	// is zero unless marker-cap eviction dropped markers whose geometry
	// covered later bytes; then replay starts at the oldest retained
	// marker so no byte is replayed under the wrong grid.
	metaFloor uint64

	// baseCols/baseRows are the geometry in effect at the current floor,
	// so a replay that starts at the floor knows its starting grid
	// without any marker before it.
	baseCols uint16
	baseRows uint16

	// ringStart is the absolute position of the ring's oldest byte. The
	// head alone cannot say it: a standing lease freezes the ring while
	// the head keeps moving.
	ringStart uint64

	// leaseFloor is a certified floor: the bytes from it stay servable
	// until leaseUntil, even while the pane keeps producing. leaseTail
	// holds the output produced during that promise, so the ring keeps
	// the certified bytes instead of evicting them.
	leaseFloor uint64
	leaseUntil time.Time
	leaseTail  []byte
}

const (
	// replayWindowMaxBytes is the hard ceiling for one pane's retained
	// output, independent of configuration.
	replayWindowMaxBytes = 32 << 20

	// replayWindowResizeCap bounds retained resize markers. Crossing it
	// drops down to replayWindowResizeKeep, and the floor rises to the
	// oldest retained marker so no byte is replayed under wrong geometry.
	replayWindowResizeCap  = 16384
	replayWindowResizeKeep = 8192
)

// newReplayWindow creates a window with the given retained-byte capacity
// and spawn geometry. A nonpositive capacity disables retention but keeps
// geometry bookkeeping; the pane still produces correct live output.
func newReplayWindow(capacity int, cols, rows uint16) *replayWindow {
	if capacity > replayWindowMaxBytes {
		capacity = replayWindowMaxBytes
	}
	if capacity < 0 {
		capacity = 0
	}
	w := &replayWindow{baseCols: cols, baseRows: rows}
	if capacity > 0 {
		w.ring = NewRingBuffer(capacity)
	}
	return w
}

// capacity reports the ring capacity in bytes, zero when disabled.
func (w *replayWindow) capacity() int {
	if w == nil || w.ring == nil {
		return 0
	}
	_, capBytes := w.ring.Stats()
	return capBytes
}

// used reports the number of retained bytes.
func (w *replayWindow) used() int {
	if w == nil || w.ring == nil {
		return 0
	}
	used, _ := w.ring.Stats()
	return used
}

// physicalFloor is the first byte the ring still holds. With retention
// disabled every byte has expired, so the floor equals head.
func (w *replayWindow) physicalFloor() uint64 {
	if w.ring == nil {
		return w.head
	}
	return w.ringStart
}

// floor is the first byte a replay can serve. It is the physical floor,
// raised to the oldest retained marker when marker eviction would
// otherwise replay bytes under unknown geometry.
func (w *replayWindow) floor() uint64 {
	floor := w.physicalFloor()
	if w.metaFloor > floor {
		return w.metaFloor
	}
	return floor
}

// write admits output bytes. Callers hold the pane lock.
func (w *replayWindow) write(p []byte) {
	if w == nil || len(p) == 0 {
		return
	}
	if w.leaseActive() {
		// A certified floor is a promise: the bytes from it stay
		// servable. New output waits beside them instead of evicting
		// them, so the client that asked for them can come back.
		if len(w.leaseTail)+len(p) <= w.leaseCapacity() {
			w.leaseTail = append(w.leaseTail, p...)
			w.head += uint64(len(p))
			return
		}
		// The promise reached its memory bound. Fold the waiting bytes
		// back into the ring and let the floor move on.
		w.endLease()
	}
	if w.ring != nil {
		w.ring.Write(p)
	}
	w.head += uint64(len(p))
	if w.ring != nil {
		w.ringStart = w.head - uint64(w.used())
	}
	w.dropExpiredMarkers()
}

// leaseDuration is how long a certified floor stays servable. A client
// that was refused comes back within one round trip; the bound keeps a
// forgotten promise from pinning a pane's window forever.
var leaseDuration = 10 * time.Second

// leaseCapacity bounds the bytes a promise may hold beside the window.
// A promised floor only has to survive until the client that asked for
// it comes back, but the window's own size is not a good bound in either
// direction: too small for a fast producer (a 64 KiB window floods in a
// moment, so the promise would expire before the retry), too large for a
// pane near the 32 MiB ceiling (the promise would double it).
func (w *replayWindow) leaseCapacity() int {
	capacity := w.capacity()
	if capacity < leaseMinBytes {
		capacity = leaseMinBytes
	}
	if capacity > leaseMaxBytes {
		capacity = leaseMaxBytes
	}
	return capacity
}

const (
	// leaseMinBytes is the smallest promise a pane may hold.
	leaseMinBytes = 4 << 20

	// leaseMaxBytes is the most a promise may add to one pane.
	leaseMaxBytes = 8 << 20
)

// leaseActive reports whether a certified floor still stands.
func (w *replayWindow) leaseActive() bool {
	if w == nil || w.leaseUntil.IsZero() {
		return false
	}
	if !time.Now().Before(w.leaseUntil) {
		w.endLease()
		return false
	}
	return true
}

// certifyFloor promises that the bytes from floor stay servable for one
// round trip. The window keeps them and parks later output beside them.
//
// The refusal a client receives names the floor it can still serve. Without
// this promise the client is one round trip behind a moving floor: it asks
// for the floor the server certified, the floor moved again while the
// request was in flight, and the client never catches up. It gives up on
// the history and shows live output only.
func (w *replayWindow) certifyFloor(floor uint64) {
	if w == nil || w.ring == nil {
		return
	}
	if w.leaseActive() {
		if w.leaseFloor <= floor {
			// The standing promise starts no later, so it already
			// covers the floor this refusal names. Keep its ring in
			// place and extend it for the client that is coming back.
			w.leaseUntil = time.Now().Add(leaseDuration)
			return
		}
		w.endLease()
	}
	w.leaseFloor = floor
	w.leaseUntil = time.Now().Add(leaseDuration)
	w.leaseTail = nil
}

// refreshLease keeps a standing promise alive for a client that is paging
// through the bytes it covers. It never starts one: a promise begins with
// a refusal.
func (w *replayWindow) refreshLease(floor uint64) {
	if w == nil || w.leaseUntil.IsZero() || w.leaseFloor > floor {
		return
	}
	if w.leaseActive() {
		w.leaseUntil = time.Now().Add(leaseDuration)
	}
}

// endLease drops a standing promise. The waiting bytes become the ring's
// content, so the floor moves on to them.
func (w *replayWindow) endLease() {
	if w == nil {
		return
	}
	if len(w.leaseTail) == 0 {
		w.leaseUntil = time.Time{}
		w.leaseFloor = 0
		return
	}
	capacity := w.capacity()
	tail := w.leaseTail
	if capacity > 0 && len(tail) > capacity {
		tail = tail[len(tail)-capacity:]
	}
	if capacity > 0 {
		ring := NewRingBuffer(capacity)
		ring.Write(tail)
		w.ring = ring
		used, _ := ring.Stats()
		w.ringStart = w.head - uint64(used)
	}
	w.leaseTail = nil
	w.leaseUntil = time.Time{}
	w.leaseFloor = 0
	w.dropExpiredMarkers()
}

// dropExpiredMarkers raises the base geometry past bytes the ring has
// already released and forgets the corresponding markers.
func (w *replayWindow) dropExpiredMarkers() {
	floor := w.physicalFloor()
	drop := 0
	for drop < len(w.resizes) && w.resizes[drop].AtSeq < floor {
		drop++
	}
	if drop == 0 {
		return
	}
	last := w.resizes[drop-1]
	w.baseCols, w.baseRows = last.Cols, last.Rows
	w.floorOrd += uint64(drop)
	w.resizes = w.resizes[drop:]
}

// appendResize records a backend resize at the current head. A repeat of
// the geometry already in effect records nothing and returns changed
// false. When marker capacity is exceeded, the oldest markers are dropped
// and the floor rises to the oldest retained marker.
func (w *replayWindow) appendResize(cols, rows uint16) (ResizeMarker, uint64, bool) {
	pos := w.head
	if len(w.resizes) > 0 {
		last := w.resizes[len(w.resizes)-1]
		if last.Cols == cols && last.Rows == rows {
			return ResizeMarker{AtSeq: pos, Cols: cols, Rows: rows}, w.floorOrd + uint64(len(w.resizes)), false
		}
	} else if w.baseCols == cols && w.baseRows == rows {
		return ResizeMarker{AtSeq: pos, Cols: cols, Rows: rows}, w.floorOrd, false
	}
	marker := ResizeMarker{AtSeq: pos, Cols: cols, Rows: rows}
	if w.ring == nil {
		// With no retained bytes the baseline consumes every event.
		w.baseCols, w.baseRows = cols, rows
		w.floorOrd++
		return marker, w.floorOrd, true
	}
	if len(w.resizes) == cap(w.resizes) && len(w.resizes) < replayWindowResizeCap {
		// Expiry can slice away backing capacity. Refill a fixed-size
		// allocation instead of letting append grow it past the cap.
		retained := make([]ResizeMarker, len(w.resizes), replayWindowResizeCap)
		copy(retained, w.resizes)
		w.resizes = retained
	}
	if len(w.resizes) == replayWindowResizeCap {
		drop := len(w.resizes) - replayWindowResizeKeep
		last := w.resizes[drop-1]
		w.metaFloor = max(w.metaFloor, last.AtSeq)
		w.baseCols, w.baseRows = last.Cols, last.Rows
		w.floorOrd += uint64(drop)
		copy(w.resizes, w.resizes[drop:])
		w.resizes = w.resizes[:replayWindowResizeKeep]
	}
	w.resizes = append(w.resizes, marker)
	return marker, w.floorOrd + uint64(len(w.resizes)), true
}

// initialGeometry is the grid in effect at the replay floor.
func (w *replayWindow) initialGeometry() (uint16, uint16) {
	return w.geometryAt(w.floor())
}

// geometryAt reports the grid in effect at pos.
func (w *replayWindow) geometryAt(pos uint64) (uint16, uint16) {
	cols, rows := w.baseCols, w.baseRows
	for _, m := range w.resizes {
		if m.AtSeq > pos {
			break
		}
		cols, rows = m.Cols, m.Rows
	}
	return cols, rows
}

// lastOrdinal is the ordinal of the newest recorded marker.
func (w *replayWindow) lastOrdinal() uint64 {
	return w.floorOrd + uint64(len(w.resizes))
}

// ordinalAt reports how many markers had taken effect at pos.
func (w *replayWindow) ordinalAt(pos uint64) uint64 {
	ord := w.floorOrd
	for _, m := range w.resizes {
		if m.AtSeq > pos {
			break
		}
		ord++
	}
	return ord
}

// validFence reports whether ord is a boundary a position can certify:
// it must include every marker before pos and may exclude markers that
// land exactly at pos, never one from an earlier position.
func (w *replayWindow) validFence(pos, ord uint64) bool {
	before := w.floorOrd
	atOrBefore := w.floorOrd
	for _, m := range w.resizes {
		if m.AtSeq < pos {
			before++
			atOrBefore++
			continue
		}
		if m.AtSeq == pos {
			atOrBefore++
		}
	}
	return ord >= before && ord <= atOrBefore
}

// rangeView returns the retained bytes [from, through). The caller holds
// the pane lock and has already checked the floor.
func (w *replayWindow) rangeView(from, through uint64) []byte {
	if through <= from || w.ring == nil {
		return nil
	}
	floor := w.physicalFloor()
	if from < floor {
		return nil
	}
	// The ring holds the certified bytes; the tail holds what the pane
	// produced while the promise stood.
	ringEnd := floor + uint64(w.used())
	if through <= ringEnd {
		return w.ring.RangeView(int(from-floor), int(through-floor))
	}
	out := make([]byte, 0, through-from)
	if from < ringEnd {
		out = append(out, w.ring.RangeView(int(from-floor), int(ringEnd-floor))...)
		from = ringEnd
	}
	tailStart := ringEnd
	if from >= tailStart && through > tailStart {
		lo := int(from - tailStart)
		hi := int(through - tailStart)
		if hi > len(w.leaseTail) {
			hi = len(w.leaseTail)
		}
		if lo < hi {
			out = append(out, w.leaseTail[lo:hi]...)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// markersBetween returns retained markers in [from, through] whose
// ordinal is above afterOrdinal and at or below throughOrdinal, plus the
// last applied ordinal.
func (w *replayWindow) markersBetween(from, through, afterOrdinal, throughOrdinal uint64) ([]ResizeMarker, uint64) {
	endOrdinal := afterOrdinal
	var out []ResizeMarker
	for i, m := range w.resizes {
		ordinal := w.floorOrd + uint64(i) + 1
		if ordinal <= afterOrdinal {
			continue
		}
		if ordinal > throughOrdinal || m.AtSeq > through {
			break
		}
		if m.AtSeq < from {
			// A marker before the page start only establishes the
			// starting grid; report it so the client applies the same
			// geometry the server certified.
			out = append(out, m)
			endOrdinal = ordinal
			continue
		}
		out = append(out, m)
		endOrdinal = ordinal
	}
	return out, endOrdinal
}
