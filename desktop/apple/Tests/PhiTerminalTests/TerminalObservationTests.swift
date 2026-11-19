import Foundation
import PhiWire
import XCTest
@testable import PhiTerminal

final class TerminalObservationTests: XCTestCase {
  func testColdAttachEmitsResetWithNoHistoryBytes() async throws {
    let recorder = ObservationRecorder()
    let client = try makeClient(observer: { event in try await recorder.accept(event) })
    addTeardownBlock { await client.close() }
    let connection = UUID()
    _ = try await client.applyAttach(
      attach(oldest: 10, head: 10), connection: connection)

    let events = await recorder.events()
    XCTAssertEqual(events, [.reset(
      connection: connection, epoch: 7, frontier: 10, cols: 80, rows: 24, bytes: Data())])
    let status = await client.status()
    XCTAssertEqual(status.frontier, 10)
    XCTAssertEqual(status.replayOrdinal, 0)
    XCTAssertEqual(status.attach?.oldest, 10)
  }

  func testWarmAttachKeepsTheViewAndEmitsNoReset() async throws {
    let recorder = ObservationRecorder()
    let client = try makeClient(observer: { event in try await recorder.accept(event) })
    addTeardownBlock { await client.close() }
    let connection = UUID()
    _ = try await client.applyAttach(
      attach(oldest: 0, head: 4), connection: connection)
    _ = try await client.applyAttach(
      attach(oldest: 0, head: 9, headOrdinal: 1), connection: connection)

    let events = await recorder.events()
    XCTAssertEqual(events.count, 1, "a warm attach must not clear the view")
    let status = await client.status()
    XCTAssertEqual(status.frontier, 0)
    XCTAssertEqual(status.attach?.head, 9)
  }

  func testPageDeltaAndResizeAreOrdered() async throws {
    let recorder = ObservationRecorder()
    let client = try makeClient(observer: { event in try await recorder.accept(event) })
    addTeardownBlock { await client.close() }
    let connection = UUID()
    _ = try await client.applyAttach(
      attach(oldest: 10, head: 13, headOrdinal: 1), connection: connection)
    let page = try ReplayPage.decode(
      replay(
        start: 10, end: 13, cursor: "v1.7.13.1", through: 13,
        throughCursor: "v1.7.13.1", resizes: "[[12,40,10]]", data: Data("abc".utf8)),
      epoch: 7, from: 10, through: 13, fence: "v1.7.13.1",
      after: ReplayPosition(epoch: 7, seq: 10, ordinal: 0))
    try await client.applyReplayPage(page, source: .boundary, connection: connection)

    let events = await recorder.events()
    XCTAssertEqual(events.count, 4)
    XCTAssertEqual(events[0], .reset(
      connection: connection, epoch: 7, frontier: 10, cols: 80, rows: 24, bytes: Data()))
    XCTAssertEqual(events[1], .bytes(
      connection: connection, epoch: 7, start: 10, end: 12, data: Data("ab".utf8)))
    XCTAssertEqual(events[2], .resize(
      connection: connection, epoch: 7, position: 12, cols: 40, rows: 10))
    XCTAssertEqual(events[3], .bytes(
      connection: connection, epoch: 7, start: 12, end: 13, data: Data("c".utf8)))
    let status = await client.status()
    XCTAssertEqual(status.frontier, 13)
    XCTAssertEqual(status.replayOrdinal, 1)
    let maybeFrame = await client.readFrame()
    let frame = try XCTUnwrap(maybeFrame)
    XCTAssertEqual(frame.cols, 40)
    XCTAssertEqual(frame.rows, 10)
  }

  func testAReplayPageMustStartAtTheFrontier() async throws {
    let client = try makeClient()
    addTeardownBlock { await client.close() }
    let connection = UUID()
    _ = try await client.applyAttach(
      attach(oldest: 10, head: 20, headOrdinal: 1), connection: connection)
    let page = try ReplayPage.decode(
      replay(
        start: 11, end: 12, cursor: "v1.7.12.1", through: 20,
        throughCursor: "v1.7.20.1", data: Data("x".utf8)),
      epoch: 7, from: 11, through: 20, fence: "v1.7.20.1",
      after: ReplayPosition(epoch: 7, seq: 11, ordinal: 1))
    do {
      try await client.applyReplayPage(page, source: .boundary, connection: connection)
      XCTFail("a page starting away from the frontier was applied")
    } catch PaneWireError.protocolViolation {
      let status = await client.status()
      XCTAssertEqual(status.frontier, 10)
    }
  }

  func testOverlapIsNotEmittedTwice() async throws {
    let recorder = ObservationRecorder()
    let client = try makeClient(observer: { event in try await recorder.accept(event) })
    addTeardownBlock { await client.close() }
    let connection = UUID()
    _ = try await client.applyAttach(
      attach(oldest: 0, head: 0), connection: connection)

    var first = Phi_Websocket_Terminal_V1_TerminalOutput()
    first.start = 0
    first.data = Data("abc".utf8)
    try await client.applyOutput(first, connection: connection)
    var overlap = Phi_Websocket_Terminal_V1_TerminalOutput()
    overlap.start = 1
    overlap.data = Data("bcDE".utf8)
    try await client.applyOutput(overlap, connection: connection)

    let byteEvents = await recorder.events().compactMap { event -> (UInt64, UInt64, Data)? in
      guard case .bytes(_, _, let start, let end, let data) = event else { return nil }
      return (start, end, data)
    }
    XCTAssertEqual(byteEvents.count, 2)
    XCTAssertEqual(byteEvents[0].0, 0)
    XCTAssertEqual(byteEvents[0].1, 3)
    XCTAssertEqual(byteEvents[0].2, Data("abc".utf8))
    XCTAssertEqual(byteEvents[1].0, 3)
    XCTAssertEqual(byteEvents[1].1, 5)
    XCTAssertEqual(byteEvents[1].2, Data("DE".utf8))
    let status = await client.status()
    XCTAssertEqual(status.frontier, 5)
  }

  func testObserverFailureDoesNotCommitResetOrOutput() async throws {
    let resetRecorder = ObservationRecorder()
    await resetRecorder.failNext()
    let resetClient = try makeClient(observer: { event in try await resetRecorder.accept(event) })
    let beforeFrame = await resetClient.readFrame()
    let before = try XCTUnwrap(beforeFrame)
    do {
      _ = try await resetClient.applyAttach(attach(oldest: 10, head: 20))
      XCTFail("a failed reset observer was accepted")
    } catch PaneWireError.observerFailure {
      // The staged terminal must not replace the previous terminal.
    }
    let resetStatus = await resetClient.status()
    XCTAssertEqual(resetStatus.frontier, 0)
    XCTAssertNil(resetStatus.attach)
    let afterResetFrame = await resetClient.readFrame()
    XCTAssertEqual(try XCTUnwrap(afterResetFrame), before)
    await resetClient.close()

    let outputRecorder = ObservationRecorder()
    let outputClient = try makeClient(observer: { event in try await outputRecorder.accept(event) })
    addTeardownBlock { await outputClient.close() }
    let connection = UUID()
    _ = try await outputClient.applyAttach(
      attach(oldest: 10, head: 10), connection: connection)
    var first = Phi_Websocket_Terminal_V1_TerminalOutput()
    first.start = 10
    first.data = Data("before".utf8)
    try await outputClient.applyOutput(first, connection: connection)
    await outputRecorder.failNext()
    var output = Phi_Websocket_Terminal_V1_TerminalOutput()
    output.start = 16
    output.data = Data("after".utf8)
    do {
      try await outputClient.applyOutput(output, connection: connection)
      XCTFail("a failed output observer was accepted")
    } catch PaneWireError.observerFailure {
      // The observer's last successful display remains the checkpoint.
    }
    let outputStatus = await outputClient.status()
    XCTAssertEqual(outputStatus.frontier, 16)
    let visibleBytes = await outputRecorder.display()
    XCTAssertEqual(visibleBytes, Data("before".utf8))
    let outputEvents = await outputRecorder.events()
    XCTAssertEqual(outputEvents.count, 2)
  }

  func testCloseDuringObserverAwaitDiscardsLateWork() async throws {
    let gate = ObserverGate()
    let client = try makeClient(observer: { _ in await gate.hold() })
    let connection = UUID()
    let wire = attach(oldest: 10, head: 20)
    let applying = Task {
      try await client.applyAttach(wire, connection: connection)
    }
    try await waitForGate(gate, entered: true)
    await client.close()
    await gate.release()
    do {
      _ = try await applying.value
      XCTFail("close did not invalidate the held reset")
    } catch PaneWireError.staleConnection {
      // The staged terminal is discarded and its frontier never commits.
    }
    let status = await client.status()
    XCTAssertEqual(status.frontier, 0)
    XCTAssertNil(status.attach)
  }

  private func makeClient(
    observer: TerminalObserver? = nil
  ) throws -> PaneWireClient {
    try PaneWireClient(
      origin: URL(string: "http://127.0.0.1:1")!, paneID: "observer-pane",
      useKeychain: false, observer: observer)
  }

  private func attach(
    oldest: UInt64, head: UInt64, floorOrdinal: UInt64 = 0, headOrdinal: UInt64? = nil
  ) -> Phi_Websocket_Terminal_V1_TerminalAttach {
    var wire = Phi_Websocket_Terminal_V1_TerminalAttach()
    wire.epoch = 7
    wire.oldest = oldest
    wire.head = head
    wire.initialCols = 80
    wire.initialRows = 24
    wire.floorCols = 80
    wire.floorRows = 24
    wire.headCols = 80
    wire.headRows = 24
    wire.floorEventCursor = ReplayPosition(
      epoch: 7, seq: oldest, ordinal: floorOrdinal).description
    wire.eventCursor = ReplayPosition(
      epoch: 7, seq: head, ordinal: headOrdinal ?? floorOrdinal).description
    return wire
  }

  private func replay(
    start: UInt64, end: UInt64, cursor: String, through: UInt64,
    throughCursor: String, resizes: String = "[]", data: Data
  ) -> Data {
    let header = """
      {"epoch":7,"start":\(start),"end":\(end),"through":\(through),\
      "event_cursor":"\(cursor)","through_event_cursor":"\(throughCursor)",\
      "initial_cols":80,"initial_rows":24,"resizes":\(resizes)}
      """
    var body = withUnsafeBytes(of: UInt32(header.utf8.count).bigEndian) { Data($0) }
    body.append(contentsOf: header.utf8)
    body.append(data)
    return body
  }
}

private enum ObserverTestError: Error {
  case rejected
}

private actor ObservationRecorder {
  private var recorded: [TerminalObservation] = []
  private var visibleBytes = Data()
  private var shouldFailNext = false

  func accept(_ event: TerminalObservation) throws {
    if shouldFailNext {
      shouldFailNext = false
      throw ObserverTestError.rejected
    }
    recorded.append(event)
    switch event {
    case .reset(_, _, _, _, _, let bytes): visibleBytes = bytes
    case .bytes(_, _, _, _, let bytes): visibleBytes.append(bytes)
    case .resize: break
    }
  }

  func failNext() { shouldFailNext = true }
  func events() -> [TerminalObservation] { recorded }
  func display() -> Data { visibleBytes }
}

private actor ObserverGate {
  private var entered = false
  private var released = false
  private var continuation: CheckedContinuation<Void, Never>?

  func hold() async {
    entered = true
    guard !released else { return }
    await withCheckedContinuation { continuation = $0 }
  }

  func release() {
    released = true
    continuation?.resume()
    continuation = nil
  }

  func hasEntered() -> Bool { entered }
}

private func waitForGate(
  _ gate: ObserverGate, entered: Bool, timeout: Duration = .seconds(5)
) async throws {
  let deadline = ContinuousClock.now + timeout
  while ContinuousClock.now < deadline {
    if await gate.hasEntered() == entered { return }
    try await Task.sleep(for: .milliseconds(10))
  }
  throw NSError(
    domain: "TerminalObservationTests", code: 1,
    userInfo: [NSLocalizedDescriptionKey: "observer gate did not reach its expected state"])
}
