import AppKit
import XCTest
@testable import PhiKit
@testable import PhiSwiftTermSpike

final class PhiChromeTests: XCTestCase {
  @MainActor
  func testSidebarListsSessionsAndResumesThem() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    let old = Date().addingTimeInterval(-3600)
    let sessions = [
      PhiSession(
        id: "s1", title: "refactor the parser", cwd: "/tmp/w", coder: "claude",
        timeUpdated: old),
      PhiSession(
        id: "s2", title: "", cwd: "/tmp/w", coder: "claude", timeUpdated: Date()),
    ]
    controller.setSessions(sessions)
    XCTAssertEqual(controller.sidebar.items.map(\.id), ["s1", "s2"])
    XCTAssertEqual(controller.sidebar.items.map(\.title), ["refactor the parser", "s2"])
    for item in controller.sidebar.items {
      XCTAssertNil(item.status, "server sessions carry no live dot")
    }

    var resumed: PhiSession?
    controller.onResumeSession = { resumed = $0 }
    controller.sidebar.onSelect?("s1")
    XCTAssertEqual(resumed?.id, "s1")

    // Open panes stay in the tab strip, not the session list.
    controller.addTab(paneID: "pane-a", title: "bash")
    XCTAssertEqual(controller.sidebar.items.map(\.id), ["s1", "s2"])
    XCTAssertEqual(controller.tabCount, 1)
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
    controller.setSessions([
      PhiSession(
        id: "s1", title: "session", cwd: "/tmp/w", coder: "bash", timeUpdated: Date()),
    ])
    XCTAssertNil(controller.sidebar.status(for: "s1"), "sessions have no live dot")
    XCTAssertNil(controller.sidebar.items.first?.status)

    controller.serverLabel = "127.0.0.1:17071"
    XCTAssertEqual(controller.sidebar.footerText, "127.0.0.1:17071")
  }

  @MainActor
  func testCoderBandSelectsTheCoderAndSignalsARefetch() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    var refetches: [String?] = []
    controller.sidebar.onCoderFilter = { refetches.append(controller.sidebar.selectedCoder) }

    controller.sidebar.coderButton("pi")?.performClick(nil)
    XCTAssertEqual(controller.sidebar.selectedCoder, "pi")
    controller.sidebar.coderButton("pi")?.performClick(nil)
    XCTAssertNil(controller.sidebar.selectedCoder)
    XCTAssertEqual(refetches, ["pi", nil], "every band change signals a session refetch")
  }

  @MainActor
  func testHeaderPanelButtonsToggleTheRightPanel() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    XCTAssertTrue(controller.rightPanel.isHidden, "the terminal owns the space by default")
    let before = controller.terminalView.superview?.frame.width ?? 0

    controller.header.markdownButton.performClick(nil)
    XCTAssertFalse(controller.rightPanel.isHidden)
    XCTAssertEqual(controller.rightPanel.kind, .markdown)
    let withPanel = controller.terminalView.superview?.frame.width ?? 0
    XCTAssertLessThan(withPanel, before, "the terminal gives way to the panel")

    controller.header.diffButton.performClick(nil)
    XCTAssertEqual(controller.rightPanel.kind, .diff)

    controller.header.diffButton.performClick(nil)
    XCTAssertTrue(controller.rightPanel.isHidden, "the same button hides the panel again")
    XCTAssertEqual(controller.terminalView.superview?.frame.width ?? 0, before)
  }

  /// The panel needs its width inside the window minimum, or the terminal
  /// would be squeezed through zero at the smallest legal window.
  @MainActor
  func testPanelOpenRaisesTheWindowMinimum() throws {
    let controller = SpikeWindow()
    let window = try XCTUnwrap(controller.window)
    defer {
      controller.closeSession()
      window.close()
    }
    controller.addTab(paneID: "pane-a", title: "bash")
    controller.addTab(paneID: "pane-b", title: "pi")
    let baseMinimum = window.contentMinSize.width
    controller.header.markdownButton.performClick(nil)
    XCTAssertEqual(
      window.contentMinSize.width, baseMinimum + 420,
      accuracy: 0.5, "the open panel must join the minimum")
    // Selecting a different tab recomputes the terminal minimum while the
    // panel is open; hiding it must return to the tab's base minimum.
    controller.selectTab(paneID: "pane-a")
    XCTAssertEqual(window.contentMinSize.width, baseMinimum + 420, accuracy: 0.5)
    controller.header.markdownButton.performClick(nil)
    XCTAssertEqual(window.contentMinSize.width, baseMinimum, accuracy: 0.5)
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
