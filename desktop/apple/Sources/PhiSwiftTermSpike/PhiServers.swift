import AppKit

/// Saved server profiles for the rail, and the desktop's stable Greek glyphs.
///
/// The desktop shell derives one Greek letter per server from a stable hash of
/// the canonical hostname (`greekGlyphForHostname` in the desktop renderer), so
/// a saved server keeps its glyph across sessions with no manual assignment.
/// The native rail uses the same pool and the same FNV-1a hash, Φ/φ excluded —
/// the brand mark belongs to the header.
enum PhiServerGlyph {
  /// Every uppercase and lowercase Greek letter (Φ/φ excluded) plus final sigma.
  static let pool: [String] = [
    "Α", "α", "Β", "β", "Γ", "γ", "Δ", "δ", "Ε", "ε", "Ζ", "ζ", "Η", "η",
    "Θ", "θ", "Ι", "ι", "Κ", "κ", "Λ", "λ", "Μ", "μ", "Ν", "ν", "Ξ", "ξ",
    "Ο", "ο", "Π", "π", "Ρ", "ρ", "Σ", "σ", "Τ", "τ", "Υ", "υ", "Χ", "χ",
    "Ψ", "ψ", "Ω", "ω", "ς",
  ]

  /// Case counterpart for collision disambiguation (ς → Σ).
  static let counterpart: [String: String] = {
    var map: [String: String] = [:]
    var index = 0
    while index + 1 < pool.count {
      map[pool[index]] = pool[index + 1]
      map[pool[index + 1]] = pool[index]
      index += 2
    }
    map["ς"] = "Σ"
    return map
  }()

  /// Uppercased canonical hostname with `.local`, scheme and explicit port
  /// stripped (IPv6 colons kept) — the desktop renderer's `canonicalHostname`.
  static func canonicalHostname(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    if s.hasSuffix(".LOCAL.") {
      s.removeLast(7)
    } else if s.hasSuffix(".LOCAL") {
      s.removeLast(6)
    }
    if let range = s.range(of: "^[A-Z][A-Z0-9+.-]*://", options: .regularExpression) {
      s.removeSubrange(range)
    }
    if let regex = try? NSRegularExpression(pattern: "\\[?([^:\\[\\]]+):\\d+$"),
       let match = regex.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
       let host = Range(match.range(at: 1), in: s) {
      s = String(s[host])
    }
    return s
  }

  /// FNV-1a 32-bit over UTF-16 code units, exactly the desktop's hash.
  static func fnv1a(_ input: String) -> UInt32 {
    var hash: UInt32 = 0x811c_9dc5
    for unit in input.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 1_677_7619
    }
    return hash
  }

  /// The stable glyph for a hostname. Collisions resolve to the case-different
    /// letter first, then Greek numeral marks (Αʹ, Αʹʹ, …). `used` carries the
  /// glyphs already shown in the current rail render.
  static func glyph(for hostname: String, used: Set<String> = []) -> String {
    let canonical = canonicalHostname(hostname)
    let base = pool[Int(fnv1a(canonical)) % pool.count]
    if !used.contains(base) { return base }
    if let swapped = counterpart[base], !used.contains(swapped) { return swapped }
    var marks = 1
    var candidate = base + String(repeating: "ʹ", count: marks)
    while used.contains(candidate), marks < 8 {
      marks += 1
      candidate = base + String(repeating: "ʹ", count: marks)
    }
    return candidate
  }

  static func glyph(for origin: URL, used: Set<String> = []) -> String {
    glyph(for: origin.host ?? origin.absoluteString, used: used)
  }
}

/// The saved-server list behind the rail. Origins persist in the same
/// preferences the catalog's remembered address uses; the active origin is the
/// chip the rail highlights.
@MainActor
final class PhiServerStore {
  static let serversKey = "phi.spike.servers"
  static let activeKey = "phi.spike.activeServer"

  private let defaults: UserDefaults
  private(set) var servers: [URL] = []
  private(set) var active: URL?
  /// Fired after any mutation, so every open window can redraw its rail.
  var onChange: (() -> Void)?

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    load()
  }

  /// Adds a server, or returns false when it is already saved. A new server
  /// becomes the active chip, like the desktop's add flow.
  @discardableResult
  func add(_ origin: URL) -> Bool {
    if servers.contains(origin) {
      select(origin)
      return false
    }
    servers.append(origin)
    active = origin
    save()
    return true
  }

  /// Selects a saved server. An unknown origin is added first, so a chip always
  /// exists for the active rail entry.
  func select(_ origin: URL) {
    if !servers.contains(origin) { servers.append(origin) }
    active = origin
    save()
  }

  private func load() {
    let raw = defaults.stringArray(forKey: Self.serversKey) ?? []
    servers = raw.compactMap(URL.init(string:))
    if let activeString = defaults.string(forKey: Self.activeKey) {
      active = servers.first(where: { $0.absoluteString == activeString }) ?? servers.first
    } else {
      active = servers.first
    }
  }

  private func save() {
    defaults.set(servers.map(\.absoluteString), forKey: Self.serversKey)
    defaults.set(active?.absoluteString ?? "", forKey: Self.activeKey)
    onChange?()
  }
}

/// The add-server window, styled after the desktop picker: one URL field, an
/// inline error, and Add/Cancel.
@MainActor
final class PhiServerPickerWindow: NSWindowController, NSTextFieldDelegate {
  /// Called with a validated origin when the user adds a server.
  var onAdd: ((URL) -> Void)?

  private let title = NSTextField(labelWithString: "Add Phi server")
  /// Test and layout seams, matching the other chrome views.
  let field = NSTextField()
  let errorLabel = NSTextField(labelWithString: "")
  let cancelButton = NSButton()
  let addButton = NSButton()
  private let root = PhiBackgroundView()

  init() {
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 460, height: 170),
      styleMask: [.titled, .closable],
      backing: .buffered, defer: false)
    super.init(window: window)
    window.title = "Phi"
    window.appearance = NSAppearance(named: .darkAqua)
    window.backgroundColor = PhiTheme.base
    window.isReleasedWhenClosed = false
    window.center()
    buildContent()
    window.makeFirstResponder(field)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private func buildContent() {
    let width: CGFloat = 460
    let height: CGFloat = 170
    root.frame = NSRect(x: 0, y: 0, width: width, height: height)
    root.fillColor = PhiTheme.base
    root.autoresizingMask = [.width, .height]
    window?.contentView = root

    title.font = PhiTheme.ui(15, weight: .semibold)
    title.textColor = PhiTheme.textPrimary
    title.frame = NSRect(x: 16, y: height - 16 - 20, width: width - 32, height: 20)
    title.autoresizingMask = [.width, .minYMargin]
    root.addSubview(title)

    PhiTheme.styleField(field, monospaced: true)
    field.placeholderString = "http://host:7070"
    field.font = PhiTheme.mono(13)
    field.delegate = self
    field.target = self
    field.action = #selector(add)
    field.frame = NSRect(x: 16, y: height - 16 - 20 - 10 - 30, width: width - 32, height: 30)
    field.autoresizingMask = [.width, .minYMargin]
    root.addSubview(field)

    errorLabel.font = PhiTheme.ui(11)
    errorLabel.textColor = PhiTheme.danger
    errorLabel.lineBreakMode = .byTruncatingTail
    errorLabel.frame = NSRect(x: 16, y: 64, width: width - 32, height: 16)
    errorLabel.autoresizingMask = [.width, .maxYMargin]
    errorLabel.isHidden = true
    root.addSubview(errorLabel)

    PhiTheme.styleQuietButton(cancelButton, title: "Cancel")
    cancelButton.keyEquivalent = "\u{1b}"
    cancelButton.target = self
    cancelButton.action = #selector(cancel)
    cancelButton.frame = NSRect(x: width - 16 - 88 - 8 - 88, y: 16, width: 88, height: 30)
    cancelButton.autoresizingMask = [.minYMargin]
    root.addSubview(cancelButton)

    PhiTheme.styleAccentButton(addButton, title: "Add")
    addButton.keyEquivalent = "\r"
    addButton.target = self
    addButton.action = #selector(add)
    addButton.frame = NSRect(x: width - 16 - 88, y: 16, width: 88, height: 30)
    addButton.autoresizingMask = [.minYMargin]
    root.addSubview(addButton)
  }

  /// The typed address as an http(s) origin, or nil with the inline error set.
  private func validatedOrigin() -> URL? {
    let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let origin = SpikeOptions.origin(from: text) else {
      errorLabel.stringValue = "Enter an http(s) server address, with no path or credentials."
      errorLabel.isHidden = false
      return nil
    }
    errorLabel.isHidden = true
    return origin
  }

  @objc private func add() {
    guard let origin = validatedOrigin() else { return }
    onAdd?(origin)
    window?.orderOut(nil)
    field.stringValue = ""
  }

  @objc private func cancel() {
    window?.orderOut(nil)
    errorLabel.isHidden = true
  }

  func control(
    _ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector
  ) -> Bool {
    if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
      cancel()
      return true
    }
    return false
  }
}
