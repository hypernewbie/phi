import Foundation
import PhiWire
import XCTest

@testable import PhiTerminal

/// Recovery gate for the raw-replay contract: attach decisions, floor resets,
/// ordered page application, and an allocator that returns every byte it took.
final class PaneRecoveryTests: XCTestCase {
  // MARK: - Attach decisions

  func testAColdAttachStartsAtTheCertifiedFloor() throws {
    let plan = try PaneWireClient.AttachPlan(
      wire: attach(oldest: 10, head: 60, floorOrdinal: 3, headOrdinal: 5),
      currentEpoch: nil)
    XCTAssertTrue(plan.needsReset, "a cold attach owns no display yet")
    XCTAssertEqual(plan.resetPosition, 10)
    XCTAssertEqual(plan.resetOrdinal, 3)
    XCTAssertEqual(plan.replayFrom, 10)
    XCTAssertEqual(plan.replayThrough, 60)
    XCTAssertEqual(plan.replayFence, ReplayPosition(epoch: 7, seq: 60, ordinal: 5))
    XCTAssertTrue(plan.needsReplay)
    XCTAssertFalse(plan.replacesEpoch, "a first attach replaces nothing")
  }

  func testAWarmAttachKeepsTheDisplayAndReplaysOnlyTheDelta() throws {
    let plan = try PaneWireClient.AttachPlan(
      wire: attach(oldest: 10, head: 60, floorOrdinal: 3, headOrdinal: 5),
      currentEpoch: 7, currentFrontier: 30, currentOrdinal: 4)
    XCTAssertFalse(plan.needsReset)
    XCTAssertFalse(plan.replacesEpoch)
    XCTAssertFalse(plan.lostFloor)
    XCTAssertEqual(plan.replayFrom, 30)
    XCTAssertEqual(plan.replayOrdinal, 4)
    XCTAssertEqual(plan.replayThrough, 60)
  }

  func testAFloorAboveTheFrontierRestartsAtTheNewFloor() throws {
    let plan = try PaneWireClient.AttachPlan(
      wire: attach(oldest: 56, head: 60, floorOrdinal: 8, headOrdinal: 8),
      currentEpoch: 7, currentFrontier: 40, currentOrdinal: 4)
    XCTAssertTrue(plan.needsReset)
    XCTAssertTrue(plan.lostFloor)
    XCTAssertFalse(plan.replacesEpoch)
    XCTAssertEqual(plan.resetPosition, 56)
    XCTAssertEqual(plan.resetOrdinal, 8)
  }

  func testANewEpochReplacesTheDisplayAndTheFrontier() throws {
    let plan = try PaneWireClient.AttachPlan(
      wire: attach(epoch: 8, oldest: 5, head: 30, floorOrdinal: 0, headOrdinal: 2),
      currentEpoch: 7, currentFrontier: 20, currentOrdinal: 1)
    XCTAssertTrue(plan.needsReset)
    XCTAssertTrue(plan.replacesEpoch)
    XCTAssertEqual(plan.replayFrom, 5)
    XCTAssertEqual(plan.resetOrdinal, 0)
  }

  func testAnAttachWithNoHeadBytesStillAdoptsItsGeometry() throws {
    let plan = try PaneWireClient.AttachPlan(
      wire: attach(oldest: 7, head: 7, floorOrdinal: 2, headOrdinal: 2),
      currentEpoch: 7, currentFrontier: 7, currentOrdinal: 2)
    XCTAssertFalse(plan.needsReset)
    XCTAssertFalse(plan.needsReplay)
  }

  func testMalformedAttachesAreRejected() {
    var noOldest = attach()
    noOldest.clearOldest()
    var noHead = attach()
    noHead.clearHead()
    var noEpoch = attach()
    noEpoch.clearEpoch()
    var inverted = attach(oldest: 60, head: 40)
    inverted.floorEventCursor = "v1.7.40.0"
    var checkpoint = attach()
    checkpoint.checkpoint = Phi_Websocket_Terminal_V1_TerminalCheckpoint()
    var replayFrom = attach()
    replayFrom.replayFrom = 5
    var zeroInitial = attach()
    zeroInitial.initialCols = 0
    var headCursorAtWrongSeq = attach()
    headCursorAtWrongSeq.eventCursor = "v1.7.99.0"
    var floorWithoutCursor = attach(oldest: 10, head: 60)
    floorWithoutCursor.clearFloorEventCursor()
    var floorCursorAtWrongSeq = attach(oldest: 10, head: 60)
    floorCursorAtWrongSeq.floorEventCursor = "v1.7.9.0"
    var zeroHeadGeometry = attach(oldest: 10, head: 60)
    zeroHeadGeometry.headCols = 0
    var zeroFloorGeometry = attach(oldest: 10, head: 60)
    zeroFloorGeometry.floorRows = 0

    let cases: [(String, Phi_Websocket_Terminal_V1_TerminalAttach, UInt64?, UInt64, UInt64)] = [
      ("no oldest", noOldest, nil, 0, 0),
      ("no head", noHead, nil, 0, 0),
      ("no epoch", noEpoch, nil, 0, 0),
      ("oldest above head", inverted, nil, 0, 0),
      ("checkpoint present", checkpoint, nil, 0, 0),
      ("replay_from present", replayFrom, nil, 0, 0),
      ("zero initial columns", zeroInitial, nil, 0, 0),
      ("head cursor names another byte", headCursorAtWrongSeq, nil, 0, 0),
      ("floor without its cursor", floorWithoutCursor, nil, 0, 0),
      ("floor cursor names another byte", floorCursorAtWrongSeq, nil, 0, 0),
      ("zero head geometry", zeroHeadGeometry, nil, 0, 0),
      ("zero floor geometry", zeroFloorGeometry, nil, 0, 0),
      ("local frontier past the head", attach(), 7, 120, 0),
      ("local ordinal past the head", attach(headOrdinal: 2), 7, 10, 9),
    ]
    for (label, wire, epoch, frontier, ordinal) in cases {
      XCTAssertThrowsError(
        try PaneWireClient.AttachPlan(
          wire: wire, currentEpoch: epoch, currentFrontier: frontier,
          currentOrdinal: ordinal), label
      ) { error in
        guard case PaneWireError.protocolViolation = error else {
          return XCTFail("\(label): unexpected error \(error)")
        }
      }
    }
  }

  // MARK: - Replay pages

  func testPageDecodesAndAppliesItsResizeMarkersInPlace() throws {
    let data = Data("aabbcc".utf8)
    let body = replay(
      start: 10, end: 16, cursor: "v1.7.16.2", through: 16,
      throughCursor: "v1.7.16.2", resizes: "[[12,20,5],[14,10,3]]", data: data)
    let page = try ReplayPage.decode(
      body, epoch: 7, from: 10, through: 16, fence: "v1.7.16.2",
      after: ReplayPosition(epoch: 7, seq: 10, ordinal: 0))
    XCTAssertEqual(page.start, 10)
    XCTAssertEqual(page.end, 16)
    XCTAssertEqual(page.resizes, [
      ReplayPage.Resize(at: 12, cols: 20, rows: 5),
      ReplayPage.Resize(at: 14, cols: 10, rows: 3),
    ])
    XCTAssertEqual(page.data, data)

    let session = try XCTUnwrap(TerminalSession(cols: 80, rows: 24))
    for segment in page.segments(from: 10) {
      switch segment {
      case .bytes(_, _, let bytes):
        session.feed([UInt8](bytes), source: .replay)
      case .resize(_, let cols, let rows):
        session.resize(cols: cols, rows: rows)
      }
    }
    let frame = try XCTUnwrap(session.readFrame())
    session.free()
    XCTAssertEqual(frame.cols, 10)
    XCTAssertEqual(frame.rows, 3)
    XCTAssertEqual(Array(frame.cells[0].prefix(6)).map(\.text).joined(), "aabbcc")
  }

  func testReplayedPagesDoNotAnswerQueries() throws {
    let data = Data("x\u{1B}[6ny".utf8)
    let body = replay(
      start: 0, end: UInt64(data.count), cursor: "v1.7.\(data.count).0",
      through: UInt64(data.count), throughCursor: "v1.7.\(data.count).0", data: data)
    let page = try ReplayPage.decode(
      body, epoch: 7, from: 0, through: UInt64(data.count),
      fence: "v1.7.\(data.count).0", after: ReplayPosition(epoch: 7, seq: 0))

    let replayed = try XCTUnwrap(TerminalSession(cols: 80, rows: 24))
    for segment in page.segments(from: 0) {
      if case .bytes(_, _, let bytes) = segment {
        replayed.feed([UInt8](bytes), source: .replay)
      }
    }
    XCTAssertEqual(replayed.takePtyReplies(), [], "recorded history must not answer")
    replayed.free()

    let live = try XCTUnwrap(TerminalSession(cols: 80, rows: 24))
    for segment in page.segments(from: 0) {
      if case .bytes(_, _, let bytes) = segment {
        live.feed([UInt8](bytes), source: .live)
      }
    }
    XCTAssertFalse(live.takePtyReplies().isEmpty, "the same bytes live must answer")
    live.free()
  }

  func testPageBoundaryIsExactlyOneReplayPage() {
    let size = ReplayPage.maxPageBytes
    let cursor = "v1.7.\(size).0"
    XCTAssertNoThrow(
      try ReplayPage.decode(
        replay(
          start: 0, end: UInt64(size), cursor: cursor, through: UInt64(size),
          throughCursor: cursor, data: Data(repeating: 0x61, count: size)),
        epoch: 7, from: 0, through: UInt64(size), fence: cursor,
        after: ReplayPosition(epoch: 7, seq: 0)))
    XCTAssertThrowsError(
      try ReplayPage.decode(
        replay(
          start: 0, end: UInt64(size) + 1, cursor: "v1.7.\(size + 1).0",
          through: UInt64(size) + 1, throughCursor: "v1.7.\(size + 1).0",
          data: Data(repeating: 0x61, count: size + 1)),
        epoch: 7, from: 0, through: UInt64(size) + 1,
        fence: "v1.7.\(size + 1).0", after: ReplayPosition(epoch: 7, seq: 0)))
  }

  // MARK: - Replay windows

  func testAReplayWindowAdvancesOnlyPastItsCertifiedFloor() throws {
    let raw = """
      {"epoch":7,"oldest":10,"head":20,"floor_cols":80,"floor_rows":24,\
      "head_cols":100,"head_rows":30,"floor_event_cursor":"v1.7.10.2",\
      "event_cursor":"v1.7.20.3"}
      """
    let window = try XCTUnwrap(PaneWireClient.ReplayWindow.decode(raw, epoch: 7))
    XCTAssertEqual(window.oldest, 10)
    XCTAssertEqual(window.head, 20)
    XCTAssertTrue(window.advances(from: 9, ordinal: 2))
    XCTAssertTrue(window.advances(from: 10, ordinal: 1))
    XCTAssertFalse(window.advances(from: 10, ordinal: 2))
    XCTAssertFalse(window.advances(from: 11, ordinal: 0))
    XCTAssertNil(PaneWireClient.ReplayWindow.decode(raw, epoch: 8))

    let zeroGeometry = raw.replacingOccurrences(of: "\"head_cols\":100", with: "\"head_cols\":0")
    XCTAssertNil(PaneWireClient.ReplayWindow.decode(zeroGeometry, epoch: 7))
    let wrongFloor = raw.replacingOccurrences(of: "v1.7.10.2", with: "v1.7.9.2")
    XCTAssertNil(PaneWireClient.ReplayWindow.decode(wrongFloor, epoch: 7))
    let inverted = raw.replacingOccurrences(of: "v1.7.20.3", with: "v1.7.20.1")
    XCTAssertNil(PaneWireClient.ReplayWindow.decode(inverted, epoch: 7))
  }

  // MARK: - Teardown

  func testTeardownReturnsEveryByteToTheAllocator() throws {
    for iteration in 0..<20 {
      let session = try XCTUnwrap(TerminalSession(cols: 80, rows: 24))
      session.feed(Array("stress \(iteration)\r\n".utf8), source: .live)
      let snapshot = try XCTUnwrap(session.snapshotBytes())

      let restored = try XCTUnwrap(TerminalSession(restoring: snapshot))
      restored.feed(Array("\u{1B}[31mred".utf8), source: .replay)
      _ = restored.readFrame()
      restored.resize(cols: 100, rows: 30)
      // Leave a control sequence unfinished: teardown must still free it all.
      restored.feed(Array("\u{1B}[6".utf8), source: .boundary)
      _ = restored.readFrame()

      restored.free()
      session.free()
      XCTAssertEqual(restored.counters.live, 0, "iteration \(iteration): restored leaked")
      XCTAssertEqual(session.counters.live, 0, "iteration \(iteration): session leaked")
      XCTAssertGreaterThan(session.counters.allocs, 0)
      XCTAssertEqual(session.counters.allocs, session.counters.frees)
    }
  }

  func testAllocationFailureFailsClosedWithoutLeaking() {
    let exhausted = AllocatorCounters()
    exhausted.failAfterAllocs = 0
    XCTAssertNil(TerminalSession(cols: 80, rows: 24, counters: exhausted))
    XCTAssertEqual(exhausted.live, 0)
    XCTAssertEqual(exhausted.allocs, 0)

    // Somewhere part-way the engine either completes or unwinds; either answer
    // is fine, a leak is not.
    for limit in [1, 2, 3, 8] {
      let partial = AllocatorCounters()
      partial.failAfterAllocs = limit
      TerminalSession(cols: 80, rows: 24, counters: partial)?.free()
      XCTAssertEqual(partial.live, 0, "limit \(limit) leaked \(partial.live) bytes")
    }
  }

  func testFailedRestoreLeavesNeitherTerminalNorDecoderBehind() throws {
    let counters = AllocatorCounters()
    XCTAssertNil(TerminalSession(restoring: Array("not a snapshot".utf8), counters: counters))
    XCTAssertEqual(counters.live, 0, "a rejected restore leaked \(counters.live) bytes")

    // A truncated real snapshot must fail the same way.
    let source = try XCTUnwrap(TerminalSession(cols: 40, rows: 10))
    let snapshot = try XCTUnwrap(source.snapshotBytes())
    source.free()
    let truncated = AllocatorCounters()
    XCTAssertNil(
      TerminalSession(restoring: Array(snapshot.prefix(snapshot.count / 2)), counters: truncated))
    XCTAssertEqual(truncated.live, 0)
  }

  // MARK: - Replacement safety

  /// A malformed replacement attach keeps the old frame and frontier.
  func testAFailedNewEpochAttachKeepsTheOldDisplay() async throws {
    let client = try PaneWireClient(
      origin: try XCTUnwrap(URL(string: "http://127.0.0.1:1")), paneID: "pane",
      cols: 20, rows: 4, useKeychain: false)
    addTeardownBlock { await client.close() }

    _ = try await client.applyAttach(
      attach(epoch: 1, oldest: 10, head: 10, floorOrdinal: 0, headOrdinal: 0))
    var output = Phi_Websocket_Terminal_V1_TerminalOutput()
    output.start = 10
    output.data = Data("OLD-SCREEN\r\n".utf8)
    try await client.applyOutput(output)
    let oldFrame = await client.readFrame()
    let before = try XCTUnwrap(oldFrame)

    let broken = attach(
      epoch: 2, oldest: 20, head: 20, floorCols: 0, floorRows: 24,
      floorOrdinal: 0, headOrdinal: 0)
    do {
      _ = try await client.applyAttach(broken)
      XCTFail("an attach without floor geometry was accepted")
    } catch {
      guard case PaneWireError.protocolViolation = error else {
        return XCTFail("unexpected error \(error)")
      }
    }
    let newFrame = await client.readFrame()
    let after = try XCTUnwrap(newFrame)
    XCTAssertEqual(after, before, "a rejected attach must keep the old display")
    let status = await client.status()
    XCTAssertEqual(status.frontier, 22, "the frontier only moves on a successful attach")
  }

  // MARK: - Builders

  private func attach(
    epoch: UInt64 = 7, oldest: UInt64 = 0, head: UInt64 = 100,
    floorCols: UInt32 = 80, floorRows: UInt32 = 24,
    headCols: UInt32 = 80, headRows: UInt32 = 24,
    floorOrdinal: UInt64 = 0, headOrdinal: UInt64? = nil
  ) -> Phi_Websocket_Terminal_V1_TerminalAttach {
    var wire = Phi_Websocket_Terminal_V1_TerminalAttach()
    wire.epoch = epoch
    wire.oldest = oldest
    wire.head = head
    wire.initialCols = floorCols
    wire.initialRows = floorRows
    wire.floorCols = floorCols
    wire.floorRows = floorRows
    wire.headCols = headCols
    wire.headRows = headRows
    wire.floorEventCursor = ReplayPosition(
      epoch: epoch, seq: oldest, ordinal: floorOrdinal).description
    wire.eventCursor = ReplayPosition(
      epoch: epoch, seq: head, ordinal: headOrdinal ?? floorOrdinal).description
    return wire
  }

  private func replay(
    epoch: UInt64 = 7, start: UInt64, end: UInt64, cursor: String,
    through: UInt64, throughCursor: String, resizes: String = "[]", data: Data
  ) -> Data {
    let header = """
      {"epoch":\(epoch),"start":\(start),"end":\(end),"through":\(through),\
      "event_cursor":"\(cursor)","through_event_cursor":"\(throughCursor)",\
      "initial_cols":80,"initial_rows":24,"resizes":\(resizes)}
      """
    var body = withUnsafeBytes(of: UInt32(header.utf8.count).bigEndian) { Data($0) }
    body.append(contentsOf: header.utf8)
    body.append(data)
    return body
  }
}
