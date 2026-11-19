import AppKit
@testable import PhiKit
import PhiWire
import SwiftTerm
import XCTest
@testable import PhiTerminal
@testable import PhiSwiftTermSpike

final class SwiftTermGeometryTests: XCTestCase {
  @MainActor
  func testStatusLabelStaysBelowTerminalWhenWindowGrows() throws {
    let controller = SpikeWindow()
    let nativeWindow = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      nativeWindow.close()
    }
    let contentView = try XCTUnwrap(nativeWindow.contentView)
    let label = try XCTUnwrap(contentView.subviews.compactMap { $0 as? PhiStatusStrip }.first)
    let initialHeight = contentView.bounds.height

    nativeWindow.setContentSize(NSSize(width: contentView.bounds.width, height: initialHeight + 200))
    contentView.layoutSubtreeIfNeeded()

    XCTAssertGreaterThan(contentView.bounds.height, initialHeight)
    // The strip keeps its bottom padding and never climbs into the terminal.
    XCTAssertGreaterThanOrEqual(label.frame.minY, 0)
    XCTAssertLessThanOrEqual(label.frame.maxY, 22)
    let terminalFrame = controller.terminalView.convert(controller.terminalView.bounds, to: contentView)
    XCTAssertLessThanOrEqual(label.frame.maxY, terminalFrame.minY + 0.5)
  }

  @MainActor
  func testRecordedGeometryStaysIndependentOfWindowLayout() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let original = window.frame
    let connection = UUID()
    try controller.apply(.reset(
      connection: connection, epoch: 7, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    XCTAssertEqual(controller.terminalView.terminalDimensions, TerminalDimensions(cols: 80, rows: 24))
    let text = String(repeating: "X", count: 80) + "Y"
    try controller.apply(.bytes(
      connection: connection, epoch: 7, start: 0, end: 81, data: Data(text.utf8)))
    XCTAssertEqual(controller.terminalView.visibleRowsText(0..<1).first, String(repeating: "X", count: 80))
    XCTAssertTrue(controller.terminalView.visibleRowsText(1..<2).first?.hasPrefix("Y") == true)
    try controller.apply(.resize(connection: connection, epoch: 7, position: 81, cols: 40, rows: 10))
    XCTAssertEqual(window.frame, original, "recorded geometry changed the user's window")
    window.setContentSize(NSSize(width: 1100, height: 700))
    window.contentView?.layoutSubtreeIfNeeded()
    XCTAssertEqual(controller.terminalView.terminalDimensions, TerminalDimensions(cols: 40, rows: 10))
  }

  @MainActor
  func testOnlyCurrentConnectionReadinessRestoresLocalGeometry() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let connection = UUID()
    try controller.apply(.reset(
      connection: connection, epoch: 7, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    var snapshot = PaneSession.Snapshot(
      frame: .init(cols: 80, rows: [], colored: []), cursor: nil,
      status: .init(attached: true, connectionID: UUID(), geometryRevision: 1), statusLine: "ready")
    controller.updateStatus(snapshot)
    XCTAssertEqual(controller.terminalView.terminalDimensions.cols, 80)
    snapshot.status.connectionID = connection
    controller.updateStatus(snapshot)
    XCTAssertGreaterThan(controller.terminalView.terminalDimensions.cols, 80)
    try controller.apply(.reset(
      connection: UUID(), epoch: 7, frontier: 0, cols: 40, rows: 10, bytes: Data()))
    controller.updateStatus(snapshot)
    XCTAssertEqual(controller.terminalView.terminalDimensions, TerminalDimensions(cols: 40, rows: 10))
  }

  @MainActor
  func testCachedReadyStatusCannotUndoNewRecordedGeometry() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let connection = UUID()
    try controller.apply(.reset(
      connection: connection, epoch: 7, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    let ready = PaneSession.Snapshot(
      frame: .init(cols: 80, rows: [], colored: []), cursor: nil,
      status: .init(attached: true, connectionID: connection, geometryRevision: 1), statusLine: "ready")
    controller.updateStatus(ready)
    try controller.apply(.resize(connection: connection, epoch: 7, position: 0, cols: 40, rows: 10))
    controller.updateStatus(ready)
    XCTAssertEqual(controller.terminalView.terminalDimensions, TerminalDimensions(cols: 40, rows: 10))
  }

  @MainActor
  func testResetAndClosePermanentlyShutDownRetiredViews() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let original = controller.terminalView
    var closed: Set<ObjectIdentifier> = []
    controller.closeTerminalView = { view in
      closed.insert(ObjectIdentifier(view))
      return view.updateUiClosed()
    }
    try controller.apply(.reset(
      connection: UUID(), epoch: 7, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    XCTAssertTrue(closed.contains(ObjectIdentifier(original)))
    XCTAssertNil(original.terminalDelegate)
    let current = controller.terminalView
    controller.closeSession()
    XCTAssertTrue(closed.contains(ObjectIdentifier(current)))
    XCTAssertNil(current.terminalDelegate)
  }

  @MainActor
  func testRetirementRetainsViewUntilShutdownReportsCompletion() async throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let original = controller.terminalView
    var complete = false
    controller.closeTerminalView = { view in
      let closed = view.updateUiClosed()
      return view === original ? complete && closed : closed
    }
    try controller.apply(.reset(
      connection: UUID(), epoch: 7, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    XCTAssertEqual(controller.retiringViews.count, 1)
    do {
      try controller.apply(.reset(
        connection: UUID(), epoch: 7, frontier: 0, cols: 40, rows: 10, bytes: Data()))
      XCTFail("another replacement bypassed outstanding teardown")
    } catch SpikeWindowError.staleConnection {}
    complete = true
    let deadline = ContinuousClock.now + .seconds(2)
    while !controller.retiringViews.isEmpty, ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertTrue(controller.retiringViews.isEmpty)
    XCTAssertNil(original.terminalDelegate)
  }

  @MainActor
  func testRejectedReplacementIsPermanentlyClosed() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let original = controller.terminalView
    var closed = 0
    controller.closeTerminalView = { view in closed += 1; return view.updateUiClosed() }
    do {
      try controller.apply(.reset(
        connection: UUID(), epoch: 7, frontier: 0, cols: 80, rows: 24,
        bytes: Data(repeating: 65, count: ReplayPage.maxPageBytes + 1)))
      XCTFail("invalid reset was accepted")
    } catch SpikeWindowError.unsupportedGeometry {}
    XCTAssertEqual(closed, 1)
    XCTAssertTrue(controller.terminalView === original)
  }

  @MainActor
  func testUnsupportedGeometryKeepsPreviousDisplay() async throws {
    let view = SpikeTerminalView()
    let sink = ViewObservationSink(view)
    let client = try PaneWireClient(
      origin: URL(string: "http://127.0.0.1:1")!, paneID: "geometry-pane",
      useKeychain: false, observer: { event in try await sink.apply(event) })
    addTeardownBlock { await client.close() }
    let connection = UUID()
    let originalRows = view.visibleRowsText(0..<1)

    do {
      _ = try await client.applyAttach(
        attach(cols: 1, rows: 24, oldest: 0, head: 10),
        connection: connection)
      XCTFail("a one-column floor was accepted")
    } catch PaneWireError.protocolViolation {
      // The adapter rejects the floor before asking the visible view to reset.
    }
    XCTAssertEqual(view.visibleRowsText(0..<1), originalRows)
    XCTAssertNil(view.connectionID)
    let invalidCheckpointStatus = await client.status()
    XCTAssertEqual(invalidCheckpointStatus.frontier, 0)

    _ = try await client.applyAttach(
      attach(cols: 2, rows: 1, oldest: 10, head: 10),
      connection: connection)
    XCTAssertEqual(view.terminalDimensions, TerminalDimensions(cols: 2, rows: 1))
    let previousRows = view.visibleRowsText(0..<1)
    let invalidResize = try ReplayPage.decode(
      replay(start: 10, end: 12, resizes: "[[11,1,1]]", data: Data("xy".utf8)),
      epoch: 7, from: 10, through: 12, fence: "v1.7.12.1",
      after: ReplayPosition(epoch: 7, seq: 10, ordinal: 0))
    do {
      try await client.applyReplayPage(invalidResize, source: .boundary, connection: connection)
      XCTFail("a one-column resize marker was accepted")
    } catch PaneWireError.protocolViolation {
      // The whole page is validated before any bytes or geometry reach the view.
    }
    XCTAssertEqual(view.terminalDimensions, TerminalDimensions(cols: 2, rows: 1))
    XCTAssertEqual(view.visibleRowsText(0..<1), previousRows)
    let invalidResizeStatus = await client.status()
    XCTAssertEqual(invalidResizeStatus.frontier, 10)
  }

  private func attach(
    cols: UInt32, rows: UInt32, oldest: UInt64, head: UInt64
  ) -> Phi_Websocket_Terminal_V1_TerminalAttach {
    var wire = Phi_Websocket_Terminal_V1_TerminalAttach()
    wire.epoch = 7
    wire.oldest = oldest
    wire.head = head
    wire.initialCols = cols
    wire.initialRows = rows
    wire.floorCols = cols
    wire.floorRows = rows
    wire.headCols = cols
    wire.headRows = rows
    wire.floorEventCursor = ReplayPosition(epoch: 7, seq: oldest, ordinal: 0).description
    wire.eventCursor = ReplayPosition(epoch: 7, seq: head, ordinal: 0).description
    return wire
  }

  private func replay(
    start: UInt64, end: UInt64, resizes: String = "[]", data: Data
  ) -> Data {
    let header = """
      {"epoch":7,"start":\(start),"end":\(end),"through":\(end),\
      "event_cursor":"v1.7.\(end).1","through_event_cursor":"v1.7.\(end).1",\
      "initial_cols":80,"initial_rows":24,"resizes":\(resizes)}
      """
    var body = withUnsafeBytes(of: UInt32(header.utf8.count).bigEndian) { Data($0) }
    body.append(contentsOf: header.utf8)
    body.append(data)
    return body
  }
}

@MainActor
private final class ViewObservationSink: @unchecked Sendable {
  private let view: SpikeTerminalView

  init(_ view: SpikeTerminalView) { self.view = view }

  func apply(_ event: TerminalObservation) throws {
    try view.apply(event)
  }
}

extension SwiftTermGeometryTests {
  @MainActor
  func testMinimumWindowHeightLeavesRoomForTheTabStrip() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer { controller.closeSession(); window.close() }
    let connection = UUID()
    try controller.apply(.reset(
      connection: connection, epoch: 1, frontier: 0, cols: 80, rows: 24, bytes: Data()))
    window.contentView?.layoutSubtreeIfNeeded()

    let minimum = window.contentMinSize.height
    let chrome = PhiStatusStrip.height + PhiComposerView.barHeight + PhiTabStrip.height
    XCTAssertGreaterThan(
      minimum, chrome,
      "the minimum height must fit the tab strip, the composer, and the footer")
  }
}
