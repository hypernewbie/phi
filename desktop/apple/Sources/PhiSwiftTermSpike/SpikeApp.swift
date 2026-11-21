import AppKit
import Darwin
import Foundation
import PhiKit
import PhiTerminal

@main
@MainActor
enum PhiSwiftTermSpike {
  static func main() {
    do {
      let options = try SpikeOptions.parse(Array(CommandLine.arguments.dropFirst()))
      let application = NSApplication.shared
      application.setActivationPolicy(.regular)
      let delegate = SpikeApplicationDelegate(options: options)
      application.delegate = delegate
      application.run()
      withExtendedLifetime(delegate) {}
    } catch {
      fputs("PhiSwiftTermSpike: \(error)\n", stderr)
      fputs(
        """
        Usage: PhiSwiftTermSpike --state-dir <owned-path> --server <origin> --pane <id>
               PhiSwiftTermSpike --state-dir <owned-path>    # choose the server in the window

        """, stderr)
      exit(64)
    }
  }
}

struct SpikeOptions {
  /// Where the app opens: one named pane, or the pane catalog.
  enum Launch: Equatable {
    case pane(URL, String)
    case catalog(URL?)
  }

  let stateDirectory: URL
  let launch: Launch

  static func parse(_ arguments: [String]) throws -> SpikeOptions {
    var server: String?
    var pane: String?
    var statePath: String?
    var index = 0
    while index < arguments.count {
      switch arguments[index] {
      case "--server":
        guard server == nil, index + 1 < arguments.count else { throw SpikeArgumentsError.invalid }
        server = arguments[index + 1]
        index += 2
      case "--pane":
        guard pane == nil, index + 1 < arguments.count else { throw SpikeArgumentsError.invalid }
        pane = arguments[index + 1]
        index += 2
      case "--state-dir":
        guard statePath == nil, index + 1 < arguments.count else { throw SpikeArgumentsError.invalid }
        statePath = arguments[index + 1]
        index += 2
      case "--no-keychain":
        // Accepted for earlier preview instructions. This preview never uses the
        // Keychain: a password is held in memory for one connection only.
        index += 1
      default:
        throw SpikeArgumentsError.invalid
      }
    }
    guard let statePath, statePath.hasPrefix("/"), statePath != "/" else {
      throw SpikeArgumentsError.invalid
    }
    let stateDirectory = URL(fileURLWithPath: statePath, isDirectory: true).standardizedFileURL
    // A named directory that does not exist yet is ours to create: the launch
    // is the only chance to make it private before any state lands there.
    if !FileManager.default.fileExists(atPath: stateDirectory.path) {
      try FileManager.default.createDirectory(
        at: stateDirectory, withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700])
    }
    let attributes = try FileManager.default.attributesOfItem(atPath: stateDirectory.path)
    guard attributes[.type] as? FileAttributeType == .typeDirectory,
          (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid() else {
      throw SpikeArgumentsError.invalid
    }
    let launch: Launch
    switch (server, pane) {
    case (nil, nil):
      launch = .catalog(nil)
    case (let server?, let pane?):
      guard !pane.isEmpty, let origin = origin(from: server) else {
        throw SpikeArgumentsError.invalid
      }
      launch = .pane(origin, pane)
    case (let server?, nil):
      // A server alone opens the catalog at that origin.
      guard let origin = origin(from: server) else { throw SpikeArgumentsError.invalid }
      launch = .catalog(origin)
    case (nil, _?):
      // A named pane needs its server.
      throw SpikeArgumentsError.invalid
    }
    return SpikeOptions(stateDirectory: stateDirectory, launch: launch)
  }

  /// An http(s) origin with no credentials, query, fragment, or path prefix.
  static func origin(from text: String) -> URL? {
    guard let origin = URL(string: text),
          ["http", "https"].contains(origin.scheme?.lowercased() ?? ""),
          origin.host != nil, origin.user == nil, origin.password == nil,
          origin.query == nil, origin.fragment == nil,
          origin.path.isEmpty || origin.path == "/" else { return nil }
    return origin
  }
}

enum SpikeArgumentsError: Error {
  case invalid
}

@MainActor
final class SpikeApplicationDelegate: NSObject, NSApplicationDelegate {
  private let options: SpikeOptions
  private let servers = PhiServerStore()
  private var catalog: SpikeCatalogWindow?
  private var picker: PhiServerPickerWindow?
  private var windows: [SpikeWindow] = []
  private var apis: [URL: PhiAPI] = [:]

  /// One API client per origin; the credentials are origin-scoped.
  private func api(for origin: URL) -> PhiAPI {
    if let existing = apis[origin] { return existing }
    let created = PhiAPI(origin: origin)
    apis[origin] = created
    return created
  }

  init(options: SpikeOptions) {
    self.options = options
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenu()
    switch options.launch {
    case .pane(let origin, let pane):
      _ = open(origin: origin, pane: pane, title: pane, password: nil)
    case .catalog(let origin):
      showCatalog(prefilling: origin)
    }
#if DEBUG
    if let catalog { runRequestedUIDump(on: catalog) }
#endif
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  func applicationWillTerminate(_ notification: Notification) {
    for window in windows { window.closeSession() }
  }

  @objc private func showCatalog() {
    showCatalog(prefilling: nil)
  }

  private func showCatalog(prefilling origin: URL?) {
    let catalog: SpikeCatalogWindow
    if let existing = self.catalog {
      catalog = existing
    } else {
      catalog = SpikeCatalogWindow(
        stateDirectory: options.stateDirectory,
        onAttach: { [weak self] origin, pane, password in
          guard let self else { return "window closed" }
          return self.open(
            origin: origin, pane: pane.id, title: Self.title(of: pane), coder: pane.coder,
            password: password)
        })
      self.catalog = catalog
    }
    if let origin {
      catalog.setOriginText(origin)
      Task { await catalog.loadPanes(origin: origin) }
    }
    catalog.showWindow(nil)
    catalog.window?.makeKeyAndOrderFront(nil)
    NSApplication.shared.activate(ignoringOtherApps: true)
  }

#if DEBUG
  private func runRequestedUIDump(on catalog: SpikeCatalogWindow) {
    guard let request = SpikeUIDump.Request.fromEnvironment() else { return }
    if request.openPicker { showPicker() }
    Task { [weak self] in
      guard let self else { return }
      do {
        try await SpikeUIDump.run(
          request, on: catalog,
          terminalWindows: { [self] in self.windows },
          auxWindows: { [self] in
            self.picker?.window.map { [$0] } ?? []
          },
          beforeCapture: { [self] in
            if let coder = request.sessionsCoder {
              self.windows.first?.sidebar.coderButton(coder)?.performClick(nil)
            }
            if let panel = request.panel {
              self.windows.first?.togglePanel(panel)
            }
          })
        fputs("PhiSwiftTermSpike: wrote \(request.imagePath.path)\n", stderr)
      } catch {
        fputs("PhiSwiftTermSpike: UI dump failed: \(error)\n", stderr)
      }
      NSApplication.shared.terminate(nil)
    }
  }
#endif

  /// The name a tab shows: the pane title, or its coder when it has none.
  static func title(of pane: PaneCatalog.Pane) -> String {
    guard let title = pane.title, !title.isEmpty else { return pane.coder }
    return title
  }

  /// Opens one pane window, or brings the existing one forward.
  /// Returns a message when the pane could not be opened.
  @discardableResult
  private func open(
    origin: URL, pane: String, title: String, coder: String = "",
    password: AccessAuth.PasswordProvider?
  ) -> String? {
    if let existing = windows.first(where: { $0.contains(paneID: pane) }) {
      existing.selectTab(paneID: pane)
      existing.window?.makeKeyAndOrderFront(nil)
      return nil
    }
    // A visible window for the same server takes another tab; a pane from
    // another server opens its own window, like a rail switch would.
    let reusesWindow = windows.contains {
      $0.window?.isVisible == true && $0.origin == origin
    }
    let controller: SpikeWindow
    if let visible = windows.last(where: { $0.window?.isVisible == true && $0.origin == origin }) {
      controller = visible
    } else {
      controller = makeWindow()
    }
    controller.origin = origin
    let session: PaneSession
    do {
      session = try PaneSession(
        origin: origin, paneID: pane, stateDir: options.stateDirectory,
        useKeychain: false, password: password,
        terminalObserver: { [weak controller] event in
          guard let controller else { throw SpikeWindowError.staleConnection }
          try await controller.apply(event, paneID: pane)
        })
    } catch {
      if !reusesWindow { closeEmptyWindow(controller) }
      return error.localizedDescription
    }
    controller.serverLabel = origin.host ?? origin.absoluteString
    controller.api = api(for: origin)
    controller.onResumeSession = { [weak self] session in
      self?.resume(session: session, origin: origin)
    }
    servers.add(origin)
    refreshAllRails()
#if DEBUG
    if reusesWindow {
      controller.addTab(paneID: pane, title: title, session: session, coder: coder)
    } else {
      controller.paneID = pane
      controller.paneTitle = title
      controller.paneCoder = coder
      controller.start(session: session, stateDirectory: options.stateDirectory)
    }
#else
    if reusesWindow {
      controller.addTab(paneID: pane, title: title, session: session, coder: coder)
    } else {
      controller.paneID = pane
      controller.paneTitle = title
      controller.paneCoder = coder
      controller.start(session: session)
    }
#endif
    controller.showWindow(nil)
    controller.window?.makeKeyAndOrderFront(nil)
    return nil
  }

  /// A new window that reports back when it closes.
  private func makeWindow() -> SpikeWindow {
    let controller = SpikeWindow()
    controller.onClose = { [weak self] in
      self?.windows.removeAll { $0 === controller }
    }
    controller.onNewTab = { [weak self] _ in self?.showCatalog() }
    controller.onAddServer = { [weak self] _ in self?.showPicker() }
    controller.onSelectServer = { [weak self] origin in self?.selectServer(origin) }
    refreshRail(on: controller)
    windows.append(controller)
    return controller
  }

  // MARK: server rail

  /// Syncs one window's rail with the saved servers and the active chip.
  private func refreshRail(on controller: SpikeWindow) {
    var used: Set<String> = []
    controller.rail.chips = servers.servers.map { origin in
      let glyph = PhiServerGlyph.glyph(for: origin, used: used)
      used.insert(glyph)
      return PhiServerRail.Chip(origin: origin, glyph: glyph)
    }
    controller.rail.activeOrigin = servers.active
  }

  private func refreshAllRails() {
    for controller in windows { refreshRail(on: controller) }
  }

  /// A rail chip click: raise that server's newest window, or open its pane
  /// list when no window shows it yet.
  private func selectServer(_ origin: URL) {
    servers.select(origin)
    refreshAllRails()
    if let window = windows.last(where: { $0.origin == origin }) {
      window.window?.makeKeyAndOrderFront(nil)
      return
    }
    showCatalog(prefilling: origin)
  }

  /// The desktop-style add-server window.
  private func showPicker() {
    let picker: PhiServerPickerWindow
    if let existing = self.picker {
      picker = existing
    } else {
      picker = PhiServerPickerWindow()
      picker.onAdd = { [weak self] origin in
        self?.servers.add(origin)
        self?.refreshAllRails()
        self?.showCatalog(prefilling: origin)
      }
      self.picker = picker
    }
    picker.showWindow(nil)
    picker.window?.makeKeyAndOrderFront(nil)
  }

  /// Resumes one server session: spawn a pane for it, then open the window.
  private func resume(session: PhiSession, origin: URL) {
    let client = api(for: origin)
    Task { @MainActor in
      do {
        let paneID = try await client.spawn(
          coder: session.coder, cwd: session.cwd, sessionID: session.id)
        _ = self.open(
          origin: origin, pane: paneID, title: session.title, coder: session.coder,
          password: nil)
      } catch {
        NSLog("phi: resume failed: \(error)")
        await MainActor.run {
          for window in self.windows where window.origin == origin {
            window.sidebar.footerText = "resume failed: \(error)"
          }
        }
      }
    }
  }

  /// Drops a window that never got a pane, so a failed attach leaves nothing.
  private func closeEmptyWindow(_ controller: SpikeWindow) {
    windows.removeAll { $0 === controller }
    controller.window?.close()
  }

  // MARK: menu

  /// A native menu, so Quit, Hide, Copy/Paste, and reopening the catalog work.
  private func installMenu() {
    let mainMenu = NSMenu()

    let appItem = NSMenuItem()
    let appMenu = NSMenu(title: "Phi")
    appMenu.addItem(
      withTitle: "About Phi", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
      keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(
      withTitle: "Hide Phi", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(
      withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)),
      keyEquivalent: "h")
    appMenu.items.last?.keyEquivalentModifierMask = [.command, .option]
    appMenu.addItem(
      withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)),
      keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(
      withTitle: "Quit Phi", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    mainMenu.addItem(appItem)

    let editItem = NSMenuItem()
    let editMenu = NSMenu(title: "Edit")
    for (title, action, key) in [
      ("Undo", #selector(UndoManager.undo), "z"),
      ("Redo", #selector(UndoManager.redo), "Z"),
      ("Cut", #selector(NSText.cut(_:)), "x"),
      ("Copy", #selector(NSText.copy(_:)), "c"),
      ("Paste", #selector(NSText.paste(_:)), "v"),
      ("Select All", #selector(NSText.selectAll(_:)), "a"),
    ] {
      editMenu.addItem(withTitle: title, action: action, keyEquivalent: key)
    }
    editItem.submenu = editMenu
    mainMenu.addItem(editItem)

    let windowItem = NSMenuItem()
    let windowMenu = NSMenu(title: "Window")
    windowMenu.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)),
      keyEquivalent: "m")
    windowMenu.addItem(
      withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    windowMenu.addItem(.separator())
    let catalogItem = windowMenu.addItem(
      withTitle: "Pane Catalog", action: #selector(openCatalogFromMenu), keyEquivalent: "0")
    windowMenu.addItem(.separator())
    windowMenu.addItem(
      withTitle: "New Tab", action: #selector(newTabFromMenu), keyEquivalent: "t")
    let closeTabItem = windowMenu.addItem(
      withTitle: "Close Tab", action: #selector(closeTabFromMenu), keyEquivalent: "w")
    closeTabItem.target = self
    catalogItem.target = self
    windowItem.submenu = windowMenu
    mainMenu.addItem(windowItem)
    NSApplication.shared.windowsMenu = windowMenu

    NSApplication.shared.mainMenu = mainMenu
  }

  @objc private func newTabFromMenu() {
    showCatalog()
  }

  /// ⌘W closes the pane on screen, like the web app's tab; the last one closes
  /// the window.
  @objc private func closeTabFromMenu() {
    let target = windows.first { $0.window?.isKeyWindow == true } ?? windows.last
    target?.closeActiveTab()
  }

  @objc private func openCatalogFromMenu() {
    showCatalog()
  }
}
