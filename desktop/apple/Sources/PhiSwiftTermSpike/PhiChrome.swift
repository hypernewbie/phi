import AppKit

/// Shared geometry for the desktop shell chrome the native window mirrors:
/// the 48-point header, 72-point server rail, and 260-point session sidebar
/// used by the Electron shell and `web/style.css`.
enum PhiChrome {
  static let headerHeight: CGFloat = 48
  static let railWidth: CGFloat = 72
  static let sidebarWidth: CGFloat = 260
  static let sidebarHeaderHeight: CGFloat = 42
  static let sessionRowHeight: CGFloat = 44
  static let sessionRowGap: CGFloat = 4
  /// The New Session button row below the sidebar header.
  static let sidebarNewRowHeight: CGFloat = 48
  /// The coder filter band below the sidebar header.
  static let sidebarCoderRowHeight: CGFloat = 32
  /// The informational footer below the session list.
  static let sidebarFooterHeight: CGFloat = 28

  struct Coder: Equatable {
    let id: String
    let short: String
    let name: String
  }

  /// The web sidebar's coder vocabulary, compacted for a 260-point sidebar.
  static let coders: [Coder] = [
    Coder(id: "opencode", short: "OC", name: "OpenCode"),
    Coder(id: "claude", short: "CL", name: "Claude"),
    Coder(id: "agy", short: "AG", name: "Antigravity"),
    Coder(id: "pi", short: "PI", name: "Pi"),
    Coder(id: "codex", short: "CX", name: "Codex"),
    Coder(id: "bash", short: "SH", name: "Shell"),
  ]
  static let railMarkSize: CGFloat = 40
}

/// The glass header row: Φ / phi brand, the active pane, and the catalog
/// action. The native traffic lights sit in the same row because the window
/// uses a full-size content view, so the brand starts clear of them.
final class PhiHeaderView: NSView {
  var title: String {
    get { titleLabel.stringValue }
    set { titleLabel.stringValue = newValue }
  }

  var onCatalog: (() -> Void)?
  var onCopy: (() -> Void)?
  var onClosePane: (() -> Void)?
  var onMarkdown: (() -> Void)?
  var onDiff: (() -> Void)?

  let copyButton = NSButton()
  let closeButton = NSButton()
  let markdownButton = NSButton()
  let diffButton = NSButton()
  private let logo = NSTextField(labelWithString: "Φ")
  private let brand = NSTextField(labelWithString: "phi")
  private let divider = NSView()
  private let titleLabel = NSTextField(labelWithString: "")
  let catalogButton = NSButton()
  private let hairline = NSView()
  private let accentTrace = NSView()

  /// Space reserved for the native traffic lights on the left.
  static let trafficLightInset: CGFloat = 78

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.panel.cgColor

    logo.font = PhiTheme.mono(20, weight: .semibold)
    logo.textColor = PhiTheme.accent
    logo.wantsLayer = true
    logo.layer?.shadowColor = PhiTheme.accent.cgColor
    logo.layer?.shadowOpacity = 0.5
    logo.layer?.shadowRadius = 6
    logo.layer?.shadowOffset = .zero
    addSubview(logo)

    brand.font = PhiTheme.ui(13, weight: .medium)
    brand.textColor = PhiTheme.textPrimary
    addSubview(brand)

    divider.wantsLayer = true
    divider.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(divider)

    titleLabel.font = PhiTheme.ui(12)
    titleLabel.textColor = PhiTheme.textMuted
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.maximumNumberOfLines = 1
    addSubview(titleLabel)

    PhiTheme.styleQuietButton(markdownButton, title: "MD")
    markdownButton.font = PhiTheme.ui(11)
    markdownButton.target = self
    markdownButton.action = #selector(markdownClicked)
    markdownButton.toolTip = "Show the markdown viewer"
    markdownButton.setAccessibilityLabel("Show the markdown viewer")
    addSubview(markdownButton)

    PhiTheme.styleQuietButton(diffButton, title: "Diff")
    diffButton.font = PhiTheme.ui(11)
    diffButton.target = self
    diffButton.action = #selector(diffClicked)
    diffButton.toolTip = "Show the git diff"
    diffButton.setAccessibilityLabel("Show the git diff")
    addSubview(diffButton)

    PhiTheme.styleQuietButton(copyButton, title: "Copy")
    copyButton.font = PhiTheme.ui(11)
    copyButton.target = self
    copyButton.action = #selector(copyClicked)
    copyButton.toolTip = "Copy the terminal selection"
    copyButton.setAccessibilityLabel("Copy the terminal selection")
    addSubview(copyButton)

    PhiTheme.styleQuietButton(closeButton, title: "Close")
    closeButton.font = PhiTheme.ui(11)
    closeButton.target = self
    closeButton.action = #selector(closeClicked)
    closeButton.toolTip = "Close the active pane"
    closeButton.setAccessibilityLabel("Close the active pane")
    addSubview(closeButton)

    PhiTheme.styleQuietButton(catalogButton, title: "Catalog")
    catalogButton.font = PhiTheme.ui(11)
    catalogButton.target = self
    catalogButton.action = #selector(catalogClicked)
    catalogButton.toolTip = "Open the pane catalog"
    catalogButton.setAccessibilityLabel("Open the pane catalog")
    addSubview(catalogButton)

    hairline.wantsLayer = true
    hairline.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(hairline)
    accentTrace.wantsLayer = true
    accentTrace.layer?.backgroundColor = PhiTheme.accent.withAlphaComponent(0.06).cgColor
    addSubview(accentTrace)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var mouseDownCanMoveWindow: Bool { true }

  override func layout() {
    super.layout()
    let center = (bounds.height - 22) / 2
    logo.frame = NSRect(x: Self.trafficLightInset, y: center, width: 24, height: 24)
    brand.frame = NSRect(x: Self.trafficLightInset + 30, y: center + 2, width: 28, height: 18)
    divider.frame = NSRect(
      x: Self.trafficLightInset + 68, y: bounds.height - 15 - 18,
      width: 1, height: 18)
    let catalogWidth: CGFloat = 82
    let copyWidth: CGFloat = 64
    let closeWidth: CGFloat = 64
    let mdWidth: CGFloat = 52
    let diffWidth: CGFloat = 60
    let gap: CGFloat = 8
    let buttonY = (bounds.height - 28) / 2
    catalogButton.frame = NSRect(
      x: bounds.width - 16 - catalogWidth, y: buttonY,
      width: catalogWidth, height: 28)
    closeButton.frame = NSRect(
      x: catalogButton.frame.minX - gap - closeWidth, y: buttonY,
      width: closeWidth, height: 28)
    copyButton.frame = NSRect(
      x: closeButton.frame.minX - gap - copyWidth, y: buttonY,
      width: copyWidth, height: 28)
    diffButton.frame = NSRect(
      x: copyButton.frame.minX - gap - diffWidth, y: buttonY,
      width: diffWidth, height: 28)
    markdownButton.frame = NSRect(
      x: diffButton.frame.minX - gap - mdWidth, y: buttonY,
      width: mdWidth, height: 28)
    let titleX = Self.trafficLightInset + 80
    titleLabel.frame = NSRect(
      x: titleX, y: center + 2,
      width: max(markdownButton.frame.minX - gap - titleX, 10), height: 18)
    hairline.frame = NSRect(x: 0, y: 0, width: bounds.width, height: 1)
    accentTrace.frame = NSRect(x: 0, y: 1, width: bounds.width, height: 1)
  }

  @objc private func copyClicked() {
    onCopy?()
  }

  @objc private func markdownClicked() {
    onMarkdown?()
  }

  @objc private func diffClicked() {
    onDiff?()
  }

  @objc private func closeClicked() {
    onClosePane?()
  }

  @objc private func catalogClicked() {
    onCatalog?()
  }
}

/// The server rail: one 40-point chip per saved server with its stable Greek
/// glyph, the active chip in accent material, and the add button at the bottom
/// — the Electron rail's layout. The Φ brand lives in the header, so the rail
/// carries no mark chip.
final class PhiServerRail: NSView {
  typealias ChipView = PhiRailChip

  struct Chip: Equatable {
    let origin: URL
    let glyph: String
  }

  var chips: [Chip] = [] {
    didSet { syncChips() }
  }

  var activeOrigin: URL? {
    didSet { applyActive() }
  }

  /// A chip click: raise that server's window, or open its pane list.
  var onSelectServer: ((URL) -> Void)?
  /// The add action: opens the desktop-style add-server picker.
  var onAdd: (() -> Void)?

  let addButton = NSButton()
  private let hairline = NSView()
  private var chipViews: [URL: ChipView] = [:]

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.base.cgColor

    PhiTheme.styleQuietButton(addButton, title: "＋")
    addButton.attributedTitle = NSAttributedString(
      string: "＋",
      attributes: [
        .foregroundColor: PhiTheme.textMuted,
        .font: PhiTheme.ui(16, weight: .medium),
      ])
    addButton.toolTip = "Add a server"
    addButton.setAccessibilityLabel("Add a server")
    addButton.target = self
    addButton.action = #selector(addClicked)
    addSubview(addButton)

    hairline.wantsLayer = true
    hairline.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(hairline)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var mouseDownCanMoveWindow: Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    let gradient = NSGradient(
      starting: NSColor(hex: 0x1616_1C), ending: PhiTheme.base)
    gradient?.draw(in: bounds, angle: -90)
  }

  override func layout() {
    super.layout()
    let size = PhiChrome.railMarkSize
    let x = (bounds.width - size) / 2
    var y = bounds.height - 12 - size
    for chip in chips {
      chipViews[chip.origin]?.frame = NSRect(x: x, y: y, width: size, height: size)
      y -= size + 8
    }
    addButton.frame = NSRect(x: x, y: 12, width: size, height: size)
    hairline.frame = NSRect(x: bounds.width - 1, y: 0, width: 1, height: bounds.height)
  }

  /// The chip view for one server, so tests and callers can drive it.
  func chip(_ origin: URL) -> ChipView? { chipViews[origin] }

  private func syncChips() {
    let live = Set(chips.map(\.origin))
    for (origin, view) in chipViews where !live.contains(origin) {
      view.removeFromSuperview()
      chipViews.removeValue(forKey: origin)
    }
    var used: Set<String> = []
    for chip in chips {
      if let existing = chipViews[chip.origin] {
        existing.glyph = chip.glyph
        used.insert(chip.glyph)
        continue
      }
      let view = ChipView(origin: chip.origin, glyph: chip.glyph)
      view.onSelect = { [weak self] origin in self?.onSelectServer?(origin) }
      addSubview(view)
      chipViews[chip.origin] = view
      used.insert(chip.glyph)
    }
    needsLayout = true
    applyActive()
  }

  private func applyActive() {
    for (origin, view) in chipViews { view.isActive = (origin == activeOrigin) }
  }

  @objc private func addClicked() {
    onAdd?()
  }
}

/// One server chip: the desktop rail's `.rail-item` material — elevated tile,
/// accent active state with the glyph glow.
final class PhiRailChip: NSView {
  var glyph: String {
    get { label.stringValue }
    set {
      label.stringValue = newValue
      setAccessibilityLabel("Server \(newValue)")
    }
  }

  var isActive = false {
    didSet { applyAppearance() }
  }

  var onSelect: ((URL) -> Void)?
  private let origin: URL
  private let label = NSTextField(labelWithString: "")
  private var hovered = false

  init(origin: URL, glyph: String) {
    self.origin = origin
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = 6

    label.font = PhiTheme.mono(14, weight: .semibold)
    label.alignment = .center
    addSubview(label)

    self.glyph = glyph
    toolTip = origin.host ?? origin.absoluteString
    setAccessibilityRole(.button)
    applyAppearance()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    label.frame = NSRect(x: 4, y: (bounds.height - 17) / 2, width: bounds.width - 8, height: 17)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow],
        owner: self, userInfo: nil))
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    applyAppearance()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    applyAppearance()
  }

  override func mouseDown(with event: NSEvent) {
    onSelect?(origin)
  }

  private func applyAppearance() {
    if isActive {
      layer?.backgroundColor = PhiTheme.accent.withAlphaComponent(0.15).cgColor
      layer?.borderWidth = 1
      layer?.borderColor = PhiTheme.accent.cgColor
      label.textColor = PhiTheme.accentBright
      layer?.shadowColor = PhiTheme.accent.cgColor
      layer?.shadowOpacity = 0.45
      layer?.shadowRadius = 8
      layer?.shadowOffset = .zero
    } else {
      layer?.backgroundColor = PhiTheme.elevated.cgColor
      layer?.borderWidth = 1
      layer?.borderColor = (hovered ? PhiTheme.accent.withAlphaComponent(0.45) : PhiTheme.border)
        .cgColor
      label.textColor = PhiTheme.textPrimary
      layer?.shadowOpacity = 0
    }
  }
}

/// The sessions sidebar: a header, a scrollable list of open panes, and the
/// web app's active-row material (accent wash, accent border, left rail).
final class PhiSessionSidebar: NSView {
  enum Status: Equatable {
    case attached
    case recovering
    case offline
  }

  struct Item: Equatable {
    let id: String
    let title: String
    let subtitle: String
    var status: Status?
  }

  var items: [Item] = [] {
    didSet { syncRows() }
  }

  var activeID: String? {
    didSet { applyActive() }
  }

  var onSelect: ((String) -> Void)?
  var onNew: (() -> Void)?
  var onCoderFilter: (() -> Void)?
  var onRefresh: (() -> Void)?
  private(set) var selectedCoder: String?
  var footerText: String {
    get { footerLabel.stringValue }
    set { footerLabel.stringValue = newValue }
  }

  let newButton = NSButton()
  let refreshButton = NSButton()
  private let coderBar = NSView()
  private var coderButtons: [String: NSButton] = [:]
  private let footer = NSView()
  private let footerHairline = NSView()
  private let footerLabel = NSTextField(labelWithString: "phi")
  private let headerLabel = NSTextField(labelWithString: "SESSIONS")
  private let hairline = NSView()
  private let scrollView = NSScrollView()
  private let listView = PhiFlippedView()
  private let emptyLabel = NSTextField(labelWithString: "No open panes")
  private var rows: [String: PhiSessionRow] = [:]

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.panel.cgColor

    headerLabel.font = PhiTheme.ui(11, weight: .semibold)
    headerLabel.textColor = PhiTheme.textMuted
    headerLabel.attributedStringValue = NSAttributedString(
      string: "SESSIONS",
      attributes: [
        .foregroundColor: PhiTheme.textMuted,
        .font: PhiTheme.ui(11, weight: .semibold),
        .kern: 1,
      ])
    addSubview(headerLabel)

    PhiTheme.styleQuietButton(refreshButton, title: "↻")
    refreshButton.attributedTitle = NSAttributedString(
      string: "↻",
      attributes: [
        .foregroundColor: PhiTheme.textMuted,
        .font: PhiTheme.ui(12),
      ])
    refreshButton.toolTip = "Refresh the session list"
    refreshButton.setAccessibilityLabel("Refresh sessions")
    refreshButton.target = self
    refreshButton.action = #selector(refreshClicked)
    addSubview(refreshButton)

    hairline.wantsLayer = true
    hairline.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(hairline)

    coderBar.wantsLayer = true
    coderBar.layer?.backgroundColor = PhiTheme.panel.cgColor
    addSubview(coderBar)
    for coder in PhiChrome.coders {
      let button = NSButton()
      button.isBordered = false
      button.wantsLayer = true
      button.layer?.cornerRadius = 4
      button.title = coder.short
      button.identifier = NSUserInterfaceItemIdentifier(coder.id)
      button.target = self
      button.action = #selector(coderClicked(_:))
      button.toolTip = "Filter by \(coder.name); click again to show every coder"
      button.setAccessibilityLabel("Filter by \(coder.name)")
      coderBar.addSubview(button)
      coderButtons[coder.id] = button
    }
    applyCoderAppearance()

    PhiTheme.styleAccentButton(newButton, title: "＋  New Session")
    newButton.font = PhiTheme.ui(12, weight: .medium)
    newButton.target = self
    newButton.action = #selector(newSessionClicked)
    newButton.toolTip = "Open the pane catalog"
    newButton.setAccessibilityLabel("New session")
    addSubview(newButton)

    footer.wantsLayer = true
    footer.layer?.backgroundColor = PhiTheme.panel.cgColor
    addSubview(footer)
    footerHairline.wantsLayer = true
    footerHairline.layer?.backgroundColor = PhiTheme.border.cgColor
    footer.addSubview(footerHairline)
    footerLabel.font = PhiTheme.mono(10)
    footerLabel.textColor = PhiTheme.textMuted
    footerLabel.lineBreakMode = .byTruncatingMiddle
    footerLabel.maximumNumberOfLines = 1
    footer.addSubview(footerLabel)

    scrollView.drawsBackground = false
    scrollView.borderType = .noBorder
    scrollView.hasVerticalScroller = true
    scrollView.scrollerStyle = .overlay
    scrollView.autohidesScrollers = true
    scrollView.documentView = listView
    addSubview(scrollView)

    emptyLabel.font = PhiTheme.ui(11)
    emptyLabel.textColor = PhiTheme.textDim
    emptyLabel.alignment = .center
    addSubview(emptyLabel)

    let border = NSView()
    border.wantsLayer = true
    border.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(border)
    self.border = border
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private var border: NSView?

  override var mouseDownCanMoveWindow: Bool { true }

  override func layout() {
    super.layout()
    headerLabel.frame = NSRect(
      x: 16, y: bounds.height - PhiChrome.sidebarHeaderHeight
        + (PhiChrome.sidebarHeaderHeight - 14) / 2,
      width: bounds.width - 60, height: 14)
    refreshButton.frame = NSRect(
      x: bounds.width - 34, y: bounds.height - PhiChrome.sidebarHeaderHeight
        + (PhiChrome.sidebarHeaderHeight - 22) / 2,
      width: 22, height: 22)
    hairline.frame = NSRect(
      x: 0, y: bounds.height - PhiChrome.sidebarHeaderHeight,
      width: bounds.width, height: 1)
    let coderRow = PhiChrome.sidebarCoderRowHeight
    let newRow = PhiChrome.sidebarNewRowHeight
    let footerHeight = PhiChrome.sidebarFooterHeight
    coderBar.frame = NSRect(
      x: 0, y: bounds.height - PhiChrome.sidebarHeaderHeight - coderRow,
      width: bounds.width, height: coderRow)
    let buttonWidth = max((bounds.width - 16 - 5 * 4) / 6, 1)
    var x: CGFloat = 8
    for coder in PhiChrome.coders {
      coderButtons[coder.id]?.frame = NSRect(
        x: x, y: (coderRow - 24) / 2, width: buttonWidth, height: 24)
      x += buttonWidth + 4
    }
    newButton.frame = NSRect(
      x: 8, y: bounds.height - PhiChrome.sidebarHeaderHeight - coderRow - 8 - 32,
      width: max(bounds.width - 16, 1), height: 32)
    scrollView.frame = NSRect(
      x: 0, y: footerHeight, width: bounds.width,
      height: max(
        bounds.height - PhiChrome.sidebarHeaderHeight - coderRow - newRow - footerHeight, 0))
    footer.frame = NSRect(
      x: 0, y: 0, width: bounds.width, height: footerHeight)
    footerHairline.frame = NSRect(
      x: 0, y: footerHeight - 1, width: bounds.width, height: 1)
    footerLabel.frame = NSRect(
      x: 12, y: (footerHeight - 13) / 2, width: bounds.width - 24, height: 13)
    listView.frame = NSRect(
      x: 0, y: 0, width: scrollView.contentSize.width,
      height: max(scrollView.contentSize.height, listHeight()))
    listView.needsLayout = true
    emptyLabel.frame = NSRect(
      x: 16, y: scrollView.frame.midY - 8,
      width: bounds.width - 32, height: 16)
    border?.frame = NSRect(x: bounds.width - 1, y: 0, width: 1, height: bounds.height)
    layoutRows()
  }

  private func listHeight() -> CGFloat {
    guard !items.isEmpty else { return scrollView.contentSize.height }
    return 8 + CGFloat(items.count) * (PhiChrome.sessionRowHeight + PhiChrome.sessionRowGap)
  }

  private func syncRows() {
    let live = Set(items.map(\.id))
    for (id, row) in rows where !live.contains(id) {
      row.removeFromSuperview()
      rows.removeValue(forKey: id)
    }
    for item in items {
      if let existing = rows[item.id] {
        existing.title = item.title
        existing.subtitle = item.subtitle
        continue
      }
      let row = PhiSessionRow(item: item)
      row.onSelect = { [weak self] id in self?.onSelect?(id) }
      listView.addSubview(row)
      rows[item.id] = row
    }
    emptyLabel.isHidden = !items.isEmpty
    needsLayout = true
    layoutRows()
  }

  private func layoutRows() {
    let width = max(listView.bounds.width - 16, 1)
    var y: CGFloat = 8
    for item in items {
      rows[item.id]?.frame = NSRect(
        x: 8, y: y, width: width, height: PhiChrome.sessionRowHeight)
      y += PhiChrome.sessionRowHeight + PhiChrome.sessionRowGap
    }
    listView.frame.size.height = max(listHeight(), scrollView.contentSize.height)
    applyActive()
  }

  func setStatus(_ status: Status, for id: String) {
    rows[id]?.status = status
  }

  func status(for id: String) -> Status? {
    rows[id]?.status ?? items.first(where: { $0.id == id })?.status
  }

  func coderButton(_ id: String) -> NSButton? {
    coderButtons[id]
  }

  private func applyActive() {
    for (id, row) in rows { row.isActive = (id == activeID) }
  }

  @objc private func newSessionClicked() {
    onNew?()
  }

  @objc private func refreshClicked() {
    onRefresh?()
  }

  @objc private func coderClicked(_ sender: NSButton) {
    guard let id = sender.identifier?.rawValue else { return }
    selectedCoder = (selectedCoder == id) ? nil : id
    applyCoderAppearance()
    onCoderFilter?()
  }

  private func applyCoderAppearance() {
    for coder in PhiChrome.coders {
      guard let button = coderButtons[coder.id] else { continue }
      let selected = (selectedCoder == coder.id)
      button.layer?.backgroundColor =
        (selected ? PhiTheme.accent.withAlphaComponent(0.15) : NSColor.clear).cgColor
      button.layer?.borderWidth = selected ? 1 : 0
      button.layer?.borderColor = PhiTheme.accent.withAlphaComponent(0.35).cgColor
      button.attributedTitle = NSAttributedString(
        string: coder.short,
        attributes: [
          .foregroundColor: selected ? PhiTheme.accentBright : PhiTheme.textMuted,
          .font: PhiTheme.ui(9, weight: .semibold),
        ])
    }
  }
}

/// One session row. The material mirrors `.session-item` / `.session-item.active`.
private final class PhiSessionRow: NSView {
  var title: String {
    get { titleLabel.stringValue }
    set { titleLabel.stringValue = newValue }
  }

  var subtitle: String {
    get { subtitleLabel.stringValue }
    set { subtitleLabel.stringValue = newValue }
  }

  var isActive = false {
    didSet { applyAppearance() }
  }

  var status: PhiSessionSidebar.Status? {
    didSet { applyStatus() }
  }

  var onSelect: ((String) -> Void)?

  private let item: PhiSessionSidebar.Item
  private let titleLabel = NSTextField(labelWithString: "")
  private let subtitleLabel = NSTextField(labelWithString: "")
  private let statusDot = NSView()
  private let accentBar = NSView()
  private var hovered = false

  init(item: PhiSessionSidebar.Item) {
    self.item = item
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = 6
    layer?.masksToBounds = false

    accentBar.wantsLayer = true
    accentBar.layer?.backgroundColor = PhiTheme.accent.cgColor
    addSubview(accentBar)

    titleLabel.stringValue = item.title
    titleLabel.font = PhiTheme.ui(13, weight: .medium)
    titleLabel.textColor = PhiTheme.textPrimary
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.maximumNumberOfLines = 1
    addSubview(titleLabel)

    subtitleLabel.stringValue = item.subtitle
    subtitleLabel.font = PhiTheme.mono(10)
    subtitleLabel.textColor = PhiTheme.textMuted
    subtitleLabel.lineBreakMode = .byTruncatingTail
    subtitleLabel.maximumNumberOfLines = 1
    addSubview(subtitleLabel)

    statusDot.wantsLayer = true
    statusDot.layer?.cornerRadius = 3.5
    addSubview(statusDot)
    status = item.status
    applyStatus()

    setAccessibilityRole(.button)
    setAccessibilityLabel(item.title)
    applyAppearance()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    accentBar.frame = NSRect(x: 0, y: 8, width: 3, height: bounds.height - 16)
    titleLabel.frame = NSRect(
      x: 12, y: bounds.height - 8 - 17, width: max(bounds.width - 40, 10), height: 17)
    subtitleLabel.frame = NSRect(
      x: 12, y: 8, width: max(bounds.width - 24, 10), height: 13)
    statusDot.frame = NSRect(
      x: bounds.width - 16 - 7, y: bounds.height - 8 - 12, width: 7, height: 7)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow],
        owner: self, userInfo: nil))
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    applyAppearance()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    applyAppearance()
  }

  override func mouseDown(with event: NSEvent) {
    onSelect?(item.id)
  }

  private func applyStatus() {
    statusDot.isHidden = (status == nil)
    switch status {
    case .attached:
      statusDot.layer?.backgroundColor = PhiTheme.active.cgColor
      statusDot.layer?.shadowColor = PhiTheme.active.cgColor
      statusDot.layer?.shadowOpacity = 0.6
      statusDot.layer?.shadowRadius = 6
    case .recovering:
      statusDot.layer?.backgroundColor = PhiTheme.accent.cgColor
      statusDot.layer?.shadowColor = PhiTheme.accent.cgColor
      statusDot.layer?.shadowOpacity = 0.45
      statusDot.layer?.shadowRadius = 5
    case .offline:
      statusDot.layer?.backgroundColor = PhiTheme.textDim.cgColor
      statusDot.layer?.shadowOpacity = 0
    case nil:
      statusDot.layer?.shadowOpacity = 0
    }
  }

  private func applyAppearance() {
    if isActive {
      layer?.backgroundColor = PhiTheme.accent.withAlphaComponent(0.12).cgColor
      layer?.borderWidth = 1
      layer?.borderColor = PhiTheme.accent.withAlphaComponent(0.35).cgColor
      accentBar.isHidden = false
      titleLabel.textColor = PhiTheme.accentBright
    } else {
      layer?.backgroundColor =
        (hovered ? PhiTheme.elevated : NSColor.clear).cgColor
      layer?.borderWidth = hovered ? 1 : 0
      layer?.borderColor = PhiTheme.border.cgColor
      accentBar.isHidden = true
      titleLabel.textColor = hovered ? PhiTheme.textPrimary : PhiTheme.textPrimary
    }
  }
}

/// A top-anchored document view for the sidebar list.
private final class PhiFlippedView: NSView {
  override var isFlipped: Bool { true }
}
