import AppKit
import XCTest
@testable import PhiKit
@testable import PhiSwiftTermSpike

final class PhiChromeTests: XCTestCase {
  @MainActor
  func testSidebarTracksOpenTabsAndSelection() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    controller.addTab(paneID: "pane-a", title: "bash")
    controller.addTab(paneID: "pane-b", title: "pi")

    XCTAssertEqual(controller.sidebar.items.map(\.id), ["pane-a", "pane-b"])
    XCTAssertEqual(controller.sidebar.items.map(\.title), ["bash", "pi"])
    XCTAssertEqual(controller.sidebar.activeID, "pane-b")
    XCTAssertEqual(controller.header.title, "pi")

    controller.selectTab(paneID: "pane-a")
    XCTAssertEqual(controller.sidebar.activeID, "pane-a")
    XCTAssertEqual(controller.header.title, "bash")

    controller.sidebar.onSelect?("pane-b")
    XCTAssertEqual(controller.sidebar.activeID, "pane-b")
    XCTAssertEqual(controller.header.title, "pi")
  }

  @MainActor
  func testRailAddsServersWhileSidebarAndHeaderOpenTheCatalog() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    var catalogs = 0
    var pickers = 0
    controller.onNewTab = { _ in catalogs += 1 }
    controller.onAddServer = { _ in pickers += 1 }

    controller.rail.addButton.performClick(nil)
    XCTAssertEqual(pickers, 1, "the rail add action must open the server picker")
    XCTAssertEqual(catalogs, 0)

    controller.header.catalogButton.performClick(nil)
    controller.sidebar.newButton.performClick(nil)
    XCTAssertEqual(catalogs, 2, "header and sidebar must use the catalog callback")
    XCTAssertEqual(pickers, 1)
  }

  @MainActor
  func testRailChipsRenderGlyphsSelectServersAndMarkTheActiveOne() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    let first = URL(string: "http://127.0.0.1:17071")!
    let second = URL(string: "http://hyperion.example.ts.net:7070")!
    controller.rail.chips = [
      PhiServerRail.Chip(origin: first, glyph: "Α"),
      PhiServerRail.Chip(origin: second, glyph: "β"),
    ]
    XCTAssertEqual(controller.rail.chip(first)?.glyph, "Α")
    XCTAssertEqual(controller.rail.chip(second)?.glyph, "β")
    XCTAssertFalse(controller.rail.chip(first)?.isActive ?? true)

    var selected: URL?
    controller.rail.onSelectServer = { selected = $0 }
    controller.rail.chip(second)?.onSelect?(second)
    XCTAssertEqual(selected, second)

    controller.rail.activeOrigin = second
    XCTAssertTrue(controller.rail.chip(second)?.isActive ?? false)
    XCTAssertFalse(controller.rail.chip(first)?.isActive ?? true)

    // Dropping a server removes its chip.
    controller.rail.chips = [PhiServerRail.Chip(origin: first, glyph: "Α")]
    XCTAssertNil(controller.rail.chip(second))
    XCTAssertEqual(controller.rail.chips.count, 1)
  }

  @MainActor
  func testChromeOccupiesTheLeftEdgeAndLeavesTheTerminalAfterIt() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    let content = try XCTUnwrap(window.contentView)
    let terminalContainer = try XCTUnwrap(controller.terminalView.superview)

    XCTAssertEqual(controller.rail.frame.minX, 0)
    XCTAssertEqual(controller.rail.frame.width, PhiChrome.railWidth)
    XCTAssertEqual(controller.sidebar.frame.minX, PhiChrome.railWidth)
    XCTAssertEqual(controller.sidebar.frame.width, PhiChrome.sidebarWidth)
    XCTAssertEqual(
      terminalContainer.frame.minX, PhiChrome.railWidth + PhiChrome.sidebarWidth)
    XCTAssertEqual(
      terminalContainer.frame.width,
      content.bounds.width - PhiChrome.railWidth - PhiChrome.sidebarWidth)
    XCTAssertEqual(controller.header.frame.height, PhiChrome.headerHeight)
    XCTAssertEqual(controller.header.frame.maxY, content.bounds.height)
  }

  @MainActor
  func testSidebarStatusDotAndFooterFollowTheActiveSession() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    controller.addTab(paneID: "pane-a", title: "bash")
    XCTAssertEqual(controller.sidebar.status(for: "pane-a"), .recovering)

    controller.updateStatus(PaneSession.Snapshot(
      frame: .init(cols: 80, rows: [], colored: []), cursor: nil,
      status: .init(attached: true), statusLine: "attached"))
    XCTAssertEqual(controller.sidebar.status(for: "pane-a"), .attached)

    controller.serverLabel = "127.0.0.1:17071"
    XCTAssertEqual(controller.sidebar.footerText, "127.0.0.1:17071")
  }

  @MainActor
  func testCoderBandFiltersTheSessionList() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    controller.addTab(paneID: "pane-a", title: "bash", coder: "bash")
    controller.addTab(paneID: "pane-b", title: "pi", coder: "pi")
    XCTAssertEqual(controller.sidebar.items.map(\.id), ["pane-a", "pane-b"])

    controller.sidebar.coderButton("pi")?.performClick(nil)
    XCTAssertEqual(controller.sidebar.items.map(\.id), ["pane-b"])
    XCTAssertEqual(controller.sidebar.selectedCoder, "pi")

    controller.sidebar.coderButton("pi")?.performClick(nil)
    XCTAssertNil(controller.sidebar.selectedCoder)
    XCTAssertEqual(controller.sidebar.items.map(\.id), ["pane-a", "pane-b"])
  }

  @MainActor
  func testHeaderCopyAndCloseActOnTheActivePane() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    controller.addTab(paneID: "pane-a", title: "bash")
    controller.addTab(paneID: "pane-b", title: "pi")
    controller.selectTab(paneID: "pane-a")
    try controller.apply(.reset(
      connection: UUID(), epoch: 1, frontier: 0, cols: 40, rows: 8,
      bytes: Data("header copy text\r\n".utf8)))
    NSPasteboard.general.clearContents()
    controller.terminalView.selectAll(nil)
    controller.header.copyButton.performClick(nil)
    XCTAssertTrue(
      NSPasteboard.general.string(forType: .string)?.contains("header copy text") == true)

    controller.header.closeButton.performClick(nil)
    XCTAssertEqual(controller.tabCount, 1)
    XCTAssertEqual(controller.sidebar.activeID, "pane-b")
  }

  @MainActor
  func testMinimumWidthStillHoldsTheRailSidebarAndComposer() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    XCTAssertGreaterThanOrEqual(
      window.contentMinSize.width,
      PhiChrome.railWidth + PhiChrome.sidebarWidth + PhiComposerView.minimumWidth)
    XCTAssertGreaterThanOrEqual(
      window.contentMinSize.height,
      PhiChrome.headerHeight + controlStackHeight())
  }

  @MainActor
  private func controlStackHeight() -> CGFloat {
    PhiTabStrip.height + PhiComposerView.barHeight + PhiStatusStrip.height + 1
  }
}
