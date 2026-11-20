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
    let buttonWidth: CGFloat = 82
    let titleX = Self.trafficLightInset + 80
    titleLabel.frame = NSRect(
      x: titleX, y: center + 2,
      width: max(bounds.width - titleX - buttonWidth - 32, 10), height: 18)
    catalogButton.frame = NSRect(
      x: bounds.width - 16 - buttonWidth, y: (bounds.height - 28) / 2,
      width: buttonWidth, height: 28)
    hairline.frame = NSRect(x: 0, y: 0, width: bounds.width, height: 1)
    accentTrace.frame = NSRect(x: 0, y: 1, width: bounds.width, height: 1)
  }

  @objc private func catalogClicked() {
    onCatalog?()
  }
}

/// The server rail: one active-server chip and the add button, on the same
/// radial field as the Electron rail. A custom draw keeps the gradient and
/// the capture pipeline sees the same pixels the window shows.
final class PhiServerRail: NSView {
  var onOpenCatalog: (() -> Void)?

  let markButton = NSButton()
  let addButton = NSButton()
  private let hairline = NSView()

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.base.cgColor

    PhiTheme.styleQuietButton(markButton, title: "Φ")
    markButton.attributedTitle = NSAttributedString(
      string: "Φ",
      attributes: [
        .foregroundColor: PhiTheme.accent,
        .font: PhiTheme.mono(18, weight: .semibold),
      ])
    markButton.contentTintColor = PhiTheme.accent
    markButton.layer?.backgroundColor = PhiTheme.elevated.cgColor
    markButton.layer?.borderColor = PhiTheme.accent.withAlphaComponent(0.35).cgColor
    markButton.layer?.shadowColor = PhiTheme.accent.cgColor
    markButton.layer?.shadowOpacity = 0.35
    markButton.layer?.shadowRadius = 8
    markButton.layer?.shadowOffset = .zero
    markButton.toolTip = "Active server"
    markButton.setAccessibilityLabel("Active server")
    markButton.target = self
    markButton.action = #selector(openCatalog)
    addSubview(markButton)

    PhiTheme.styleQuietButton(addButton, title: "＋")
    addButton.attributedTitle = NSAttributedString(
      string: "＋",
      attributes: [
        .foregroundColor: PhiTheme.textMuted,
        .font: PhiTheme.ui(16, weight: .medium),
      ])
    addButton.toolTip = "Add a server or open a pane"
    addButton.setAccessibilityLabel("Add a server or open a pane")
    addButton.target = self
    addButton.action = #selector(openCatalog)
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
    markButton.frame = NSRect(x: x, y: bounds.height - 12 - size, width: size, height: size)
    addButton.frame = NSRect(x: x, y: 12, width: size, height: size)
    hairline.frame = NSRect(x: bounds.width - 1, y: 0, width: 1, height: bounds.height)
  }

  @objc private func openCatalog() {
    onOpenCatalog?()
  }
}

/// The sessions sidebar: a header, a scrollable list of open panes, and the
/// web app's active-row material (accent wash, accent border, left rail).
final class PhiSessionSidebar: NSView {
  struct Item: Equatable {
    let id: String
    let title: String
    let subtitle: String
  }

  var items: [Item] = [] {
    didSet { syncRows() }
  }

  var activeID: String? {
    didSet { applyActive() }
  }

  var onSelect: ((String) -> Void)?
  var onNew: (() -> Void)?

  let newButton = NSButton()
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

    hairline.wantsLayer = true
    hairline.layer?.backgroundColor = PhiTheme.border.cgColor
    addSubview(hairline)

    PhiTheme.styleAccentButton(newButton, title: "＋  New Session")
    newButton.font = PhiTheme.ui(12, weight: .medium)
    newButton.target = self
    newButton.action = #selector(newSessionClicked)
    newButton.toolTip = "Open the pane catalog"
    newButton.setAccessibilityLabel("New session")
    addSubview(newButton)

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
      width: bounds.width - 32, height: 14)
    hairline.frame = NSRect(
      x: 0, y: bounds.height - PhiChrome.sidebarHeaderHeight,
      width: bounds.width, height: 1)
    let newRow = PhiChrome.sidebarNewRowHeight
    newButton.frame = NSRect(
      x: 8, y: bounds.height - PhiChrome.sidebarHeaderHeight - 8 - 32,
      width: max(bounds.width - 16, 1), height: 32)
    scrollView.frame = NSRect(
      x: 0, y: 0, width: bounds.width,
      height: max(bounds.height - PhiChrome.sidebarHeaderHeight - newRow, 0))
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

  private func applyActive() {
    for (id, row) in rows { row.isActive = (id == activeID) }
  }

  @objc private func newSessionClicked() {
    onNew?()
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

  var onSelect: ((String) -> Void)?

  private let item: PhiSessionSidebar.Item
  private let titleLabel = NSTextField(labelWithString: "")
  private let subtitleLabel = NSTextField(labelWithString: "")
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
      x: 12, y: bounds.height - 8 - 17, width: max(bounds.width - 24, 10), height: 17)
    subtitleLabel.frame = NSRect(
      x: 12, y: 8, width: max(bounds.width - 24, 10), height: 13)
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
