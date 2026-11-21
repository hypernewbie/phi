import AppKit
import PhiKit
import WebKit

/// The right-hand panels the desktop app carries beside the terminal: the
/// markdown viewer and the git diff. One panel is visible at a time; the
/// header buttons toggle them.
final class PhiRightPanel: NSView {
  enum Kind: Int {
    case markdown = 0
    case diff = 1
  }

  let tabs = NSSegmentedControl()
  private let markdown = PhiMarkdownViewer()
  private let diff = PhiDiffViewer()

  var kind: Kind = .markdown {
    didSet {
      tabs.selectedSegment = kind.rawValue
      markdown.isHidden = kind != .markdown
      diff.isHidden = kind != .diff
      layout()
    }
  }

  var api: PhiAPI? {
    get { markdown.api }
    set {
      markdown.api = newValue
      diff.api = newValue
    }
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.panel.cgColor

    tabs.segmentStyle = .texturedRounded
    tabs.segmentCount = 2
    tabs.setLabel("MD", forSegment: 0)
    tabs.setLabel("Diff", forSegment: 1)
    tabs.setSelected(true, forSegment: 0)
    tabs.target = self
    tabs.action = #selector(tabChanged)
    tabs.font = PhiTheme.ui(11)
    addSubview(tabs)

    addSubview(markdown)
    addSubview(diff)
    diff.isHidden = true
    kind = .markdown
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    tabs.frame = NSRect(x: 8, y: bounds.height - 30, width: 140, height: 24)
    let content = bounds.insetBy(dx: 0, dy: 0)
    markdown.frame = NSRect(
      x: 0, y: 0, width: content.width, height: content.height - 32)
    diff.frame = markdown.frame
  }

  /// What the visible viewer reports, for capture records.
  var statusText: String {
    switch kind {
    case .markdown: return markdown.statusLabel.stringValue
    case .diff: return diff.statusLabel.stringValue
    }
  }

  /// Reloads the visible panel's data.
  func reload() {
    switch kind {
    case .markdown: markdown.reload()
    case .diff: diff.load()
    }
  }

  @objc private func tabChanged() {
    kind = Kind(rawValue: tabs.selectedSegment) ?? .markdown
    reload()
  }
}

/// The markdown viewer: the server's configured markdown dirs, one file at a
/// time, rendered as HTML in a dark web view with Phi's tokens.
final class PhiMarkdownViewer: NSView, WKNavigationDelegate, NSTableViewDataSource,
  NSTableViewDelegate
{
  var api: PhiAPI? {
    didSet {
      // A different server has a different markdown list.
      if oldValue?.origin != api?.origin { needsReload = true }
    }
  }

  private var needsReload = true
  private let fileList = NSTableView()
  private let fileScroll = NSScrollView()
  private let webView = WKWebView()
  let statusLabel = NSTextField(labelWithString: "")
  private var files: [PhiMarkdownFile] = []

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.panel.cgColor

    fileScroll.hasVerticalScroller = true
    fileScroll.scrollerStyle = .overlay
    fileScroll.autohidesScrollers = true
    fileScroll.borderType = .noBorder
    fileScroll.drawsBackground = true
    fileScroll.backgroundColor = PhiTheme.panel
    fileScroll.wantsLayer = true
    fileScroll.layer?.borderWidth = 1
    fileScroll.layer?.borderColor = PhiTheme.border.cgColor

    let column = NSTableColumn(identifier: .init("md"))
    column.title = ""
    column.width = 170
    fileList.addTableColumn(column)
    fileList.headerView = nil
    fileList.backgroundColor = PhiTheme.panel
    fileList.rowHeight = 28
    fileList.intercellSpacing = .zero
    fileList.dataSource = self
    fileList.delegate = self
    fileList.target = self
    fileList.action = #selector(fileClicked)
    fileList.doubleAction = #selector(fileClicked)
    fileScroll.documentView = fileList
    addSubview(fileScroll)

    webView.navigationDelegate = self
    webView.underPageBackgroundColor = PhiTheme.base
    webView.wantsLayer = true
    webView.layer?.backgroundColor = PhiTheme.base.cgColor
    addSubview(webView)

    statusLabel.font = PhiTheme.ui(11)
    statusLabel.textColor = PhiTheme.textMuted
    statusLabel.lineBreakMode = .byTruncatingTail
    addSubview(statusLabel)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    let header: CGFloat = bounds.height - 30
    statusLabel.frame = NSRect(x: 8, y: header + 4, width: bounds.width - 16, height: 16)
    fileScroll.frame = NSRect(x: 8, y: 8, width: 180, height: header - 20)
    webView.frame = NSRect(
      x: 196, y: 8, width: max(bounds.width - 204, 1), height: header - 20)
  }

  func reload() {
    guard let api, needsReload else { return }
    needsReload = false
    statusLabel.stringValue = "loading markdown…"
    Task { [weak self] in
      guard let self else { return }
      do {
        let files = try await api.markdownFiles()
        await MainActor.run {
          self.files = files
          self.fileList.reloadData()
          self.statusLabel.stringValue = files.isEmpty ? "no markdown files" : ""
          if let first = files.first {
            self.open(first)
          }
        }
      } catch {
        await MainActor.run {
          self.statusLabel.stringValue = "markdown unavailable: \(error)"
        }
      }
    }
  }

  @objc private func fileClicked() {
    let row = fileList.selectedRow
    guard row >= 0, row < files.count else { return }
    open(files[row])
  }

  private func open(_ file: PhiMarkdownFile) {
    guard let api else { return }
    statusLabel.stringValue = "loading \(file.name)…"
    Task { [weak self] in
      guard let self else { return }
      do {
        let text = try await api.markdownFile(path: file.path)
        let html = PhiMarkdownHTML.render(text, api: api, basePath: (file.path as NSString).deletingLastPathComponent)
        await MainActor.run {
          self.webView.loadHTMLString(html, baseURL: api.origin)
          self.statusLabel.stringValue = file.name
        }
      } catch {
        await MainActor.run {
          self.statusLabel.stringValue = "load failed: \(error)"
        }
      }
    }
  }

  // MARK: table

  func numberOfRows(in tableView: NSTableView) -> Int { files.count }

  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
    let label = NSTextField(labelWithString: files[row].name)
    label.font = PhiTheme.ui(12)
    label.textColor = PhiTheme.textPrimary
    label.lineBreakMode = .byTruncatingTail
    label.maximumNumberOfLines = 1
    return label
  }
}

/// Minimal markdown → HTML for the viewer: headings, fences, lists,
/// quotes, emphasis, code, links and images. Images resolve through the
/// server's markdown asset endpoint.
enum PhiMarkdownHTML {
  static func render(_ markdown: String, api: PhiAPI, basePath: String) -> String {
    var body = ""
    var inFence = false
    var inList: String?
    for rawLine in markdown.components(separatedBy: "\n") {
      let line = rawLine
      if line.hasPrefix("```") {
        if inFence {
          body += "</code></pre>\n"
          inFence = false
        } else {
          closeList(&body, &inList)
          body += "<pre><code>"
          inFence = true
        }
        continue
      }
      if inFence {
        body += escape(line) + "\n"
        continue
      }
      if line.hasPrefix("# ") {
        closeList(&body, &inList)
        body += "<h1>\(inline(line.dropFirst(2), api: api, basePath: basePath))</h1>\n"
        continue
      }
      if line.hasPrefix("## ") {
        closeList(&body, &inList)
        body += "<h2>\(inline(line.dropFirst(3), api: api, basePath: basePath))</h2>\n"
        continue
      }
      if line.hasPrefix("#### ") {
        closeList(&body, &inList)
        body += "<h3>\(inline(line.dropFirst(5), api: api, basePath: basePath))</h3>\n"
        continue
      }
      if line.hasPrefix("### ") {
        closeList(&body, &inList)
        body += "<h3>\(inline(line.dropFirst(4), api: api, basePath: basePath))</h3>\n"
        continue
      }
      if line.hasPrefix("> ") {
        closeList(&body, &inList)
        body += "<blockquote>\(inline(line.dropFirst(2), api: api, basePath: basePath))</blockquote>\n"
        continue
      }
      if line.hasPrefix("- ") || line.hasPrefix("* ") {
        openList(&body, &inList, "ul")
        body += "<li>\(inline(line.dropFirst(2), api: api, basePath: basePath))</li>\n"
        continue
      }
      // A decimal-leading paragraph ("3.14 is pi") is text, not item 14.
      if let item = line.firstMatch(of: /^([0-9]{1,3})\.\s+(.+)$/) {
        openList(&body, &inList, "ol")
        body += "<li>\(inline(item.2, api: api, basePath: basePath))</li>\n"
        continue
      }
      if line.trimmingCharacters(in: .whitespaces) == "---" {
        closeList(&body, &inList)
        body += "<hr>\n"
        continue
      }
      if line.trimmingCharacters(in: .whitespaces).isEmpty {
        closeList(&body, &inList)
        continue
      }
      closeList(&body, &inList)
      body += "<p>\(inline(line, api: api, basePath: basePath))</p>\n"
    }
    closeList(&body, &inList)
    return """
      <!doctype html><html><head><meta charset="utf-8"><style>
      \(css)
      </style></head><body>\(body)</body></html>
      """
  }

  private static func openList(_ body: inout String, _ inList: inout String?, _ tag: String) {
    if inList != tag {
      if let current = inList { body += "</\(current)>\n" }
      body += "<\(tag)>\n"
      inList = tag
    }
  }

  private static func closeList(_ body: inout String, _ inList: inout String?) {
    if let current = inList {
      body += "</\(current)>\n"
      inList = nil
    }
  }

  private static func escape(_ text: some StringProtocol) -> String {
    text
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
  }

  /// Inline spans: images, links, `code`, **bold**, *italic*. Markdown
  /// destinations are escaped and active schemes are rejected before HTML is
  /// assembled.
  static func inline(_ text: some StringProtocol, api: PhiAPI, basePath: String) -> String {
    var fragments: [String] = []
    let markerPrefix = "\u{F0000}phi\(UUID().uuidString):"
    func hold(_ html: String) -> String {
      let marker = "\(markerPrefix)\(fragments.count)\u{F0001}"
      fragments.append(html)
      return marker
    }

    // Protect code before parsing links or images, so Markdown syntax inside a
    // code span remains inert.
    var source = replacingMatches(String(text), pattern: #"`([^`]+)`"#) { captures in
      hold("<code>\(escape(captures[0]))</code>")
    }
    source = replacingMatches(source, pattern: #"!\[([^\]]*)\]\(([^)]+)\)"#) { captures in
      guard let image = markdownImageSource(captures[1], api: api, basePath: basePath) else {
        return hold(escape(captures[0]))
      }
      return hold(
        "<img alt=\"\(escapeAttribute(captures[0]))\" src=\"\(escapeAttribute(image))\">")
    }
    source = replacingMatches(source, pattern: #"\[([^\]]+)\]\(([^)]+)\)"#) { captures in
      let label = formatInlineText(captures[0])
      guard let destination = safeLinkDestination(captures[1]) else { return hold(label) }
      return hold("<a href=\"\(escapeAttribute(destination))\">\(label)</a>")
    }

    var output = formatInlineText(source)
    for (index, fragment) in fragments.enumerated().reversed() {
      output = output.replacingOccurrences(
        of: "\(markerPrefix)\(index)\u{F0001}", with: fragment)
    }
    return output
  }

  private static func formatInlineText(_ text: String) -> String {
    var out = escape(text)
    out = out.replacingOccurrences(
      of: #"`([^`]+)`"#, with: #"<code>$1</code>"#, options: .regularExpression)
    out = out.replacingOccurrences(
      of: #"\*\*([^*]+)\*\*"#, with: #"<strong>$1</strong>"#,
      options: .regularExpression)
    out = out.replacingOccurrences(
      of: #"\*([^*]+)\*"#, with: #"<em>$1</em>"#, options: .regularExpression)
    return out
  }

  private static func replacingMatches(
    _ text: String, pattern: String, transform: ([String]) -> String
  ) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
    let source = text as NSString
    let matches = regex.matches(in: text, range: NSRange(location: 0, length: source.length))
    let result = NSMutableString(string: text)
    for match in matches.reversed() {
      let captures = (1..<match.numberOfRanges).map { source.substring(with: match.range(at: $0)) }
      result.replaceCharacters(in: match.range, with: transform(captures))
    }
    return result as String
  }

  private static func markdownImageSource(_ raw: String, api: PhiAPI, basePath: String) -> String? {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty,
          !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
      return nil
    }
    if value.hasPrefix("/") || value.hasPrefix("#") { return value }
    guard let components = URLComponents(string: value) else { return nil }
    if let scheme = components.scheme {
      guard ["http", "https"].contains(scheme.lowercased()) else { return nil }
      return components.url?.absoluteString
    }
    let path = String(value.prefix { $0 != "?" && $0 != "#" })
    guard !path.isEmpty else { return nil }
    let resolved = basePath.isEmpty ? path : basePath + "/" + path
    return api.markdownAssetURL(path: resolved)?.absoluteString
  }

  private static func safeLinkDestination(_ raw: String) -> String? {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
      return nil
    }
    if let scheme = URLComponents(string: value)?.scheme,
       !["http", "https", "mailto"].contains(scheme.lowercased()) {
      return nil
    }
    return value
  }

  private static func escapeAttribute(_ text: String) -> String {
    text
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "\"", with: "&quot;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "'", with: "&#39;")
  }

  static let css = """
    :root { color-scheme: dark; }
    html, body {
      margin: 0; padding: 24px 28px;
      background: #08080a; color: #e4e3e9;
      font: 14px/1.6 -apple-system, system-ui, sans-serif;
    }
    h1, h2, h3 { color: #e4e3e9; font-weight: 600; margin: 1.2em 0 .5em; }
    h1 { font-size: 22px; border-bottom: 1px solid #1f1f26; padding-bottom: 8px; }
    h2 { font-size: 18px; }
    h3 { font-size: 15px; }
    p { margin: .6em 0; }
    a { color: #9a8dfa; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code {
      font-family: ui-monospace, Menlo, monospace; font-size: 12.5px;
      background: #141418; border: 1px solid #1f1f26; border-radius: 4px;
      padding: 1px 5px;
    }
    pre { background: #0d0d10; border: 1px solid #1f1f26; border-radius: 8px; padding: 12px 14px; overflow-x: auto; }
    pre code { background: none; border: none; padding: 0; }
    blockquote {
      margin: .8em 0; padding: 6px 14px; color: #78768a;
      border-left: 3px solid #7c6af7; background: rgba(124,106,247,.08);
    }
    ul, ol { padding-left: 22px; }
    li { margin: .25em 0; }
    hr { border: none; border-top: 1px solid #1f1f26; margin: 1.4em 0; }
    img { max-width: 100%; border-radius: 6px; }
    """
}

/// The git diff: spawns the server's diff pane, replays its raw bytes, and
/// renders the text with the web diff panel's line colours.
final class PhiDiffViewer: NSView {
  var api: PhiAPI?
  private let textView = NSTextView()
  private let scroll = NSScrollView()
  let statusLabel = NSTextField(labelWithString: "not loaded")
  private let loadButton = NSButton()
  private var loading = false

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.backgroundColor = PhiTheme.panel.cgColor

    PhiTheme.styleAccentButton(loadButton, title: "Load diff")
    loadButton.font = PhiTheme.ui(11)
    loadButton.target = self
    loadButton.action = #selector(loadClicked)
    addSubview(loadButton)

    statusLabel.font = PhiTheme.ui(11)
    statusLabel.textColor = PhiTheme.textMuted
    statusLabel.lineBreakMode = .byTruncatingTail
    addSubview(statusLabel)

    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    scroll.autohidesScrollers = true
    scroll.borderType = .noBorder
    scroll.drawsBackground = true
    scroll.backgroundColor = PhiTheme.base
    textView.drawsBackground = false
    textView.isEditable = false
    textView.autoresizingMask = [.width]
    textView.textContainerInset = NSSize(width: 12, height: 10)
    textView.font = PhiTheme.mono(12)
    scroll.documentView = textView
    addSubview(scroll)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layout() {
    super.layout()
    let header = bounds.height - 30
    loadButton.frame = NSRect(x: 8, y: header + 1, width: 88, height: 26)
    statusLabel.frame = NSRect(
      x: 104, y: header + 7, width: max(bounds.width - 112, 10), height: 16)
    scroll.frame = NSRect(x: 0, y: 0, width: bounds.width, height: header - 12)
  }

  @objc private func loadClicked() { load() }

  /// Spawns the diff pane and renders its replay.
  func load() {
    guard let api, !loading else { return }
    loading = true
    statusLabel.stringValue = "spawning diff…"
    Task { [weak self] in
      guard let self else { return }
      do {
        let pane = try await api.spawnDiff(type: "diff")
        // The diff PTY needs a beat to run git and commit its output; poll
        // until the journal carries bytes, bounded.
        var bytes = Data()
        for _ in 0..<5 {
          try await Task.sleep(for: .nanoseconds(700_000_000))
          bytes = try await api.replayAll(pane: pane)
          if !bytes.isEmpty { break }
        }
        await MainActor.run {
          self.render(bytes)
          self.loading = false
        }
      } catch {
        await MainActor.run {
          self.statusLabel.stringValue = "diff failed: \(error)"
          self.loading = false
        }
      }
    }
  }

  /// One rendered diff is bounded: a huge changeset must not chug the UI.
  static let maximumRenderedLines = 20_000

  /// The attributed diff text, capped at `limit` lines with a notice.
  static func attributed(diffText text: String, limit: Int = maximumRenderedLines)
    -> (text: NSAttributedString, shownLines: Int, truncated: Bool) {
    guard !text.isEmpty else { return (NSAttributedString(), 0, false) }
    let result = NSMutableAttributedString()
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 2
    var shown = 0
    var truncated = false
    for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
      if shown == limit {
        truncated = true
        break
      }
      let string = String(line)
      result.append(NSAttributedString(
        string: string + "\n",
        attributes: [
          .foregroundColor: lineColor(of: string),
          .font: PhiTheme.mono(12),
          .paragraphStyle: paragraph,
        ]))
      shown += 1
    }
    if truncated {
      result.append(NSAttributedString(
        string: "… \(limit) lines shown; open the diff pane on the server for the rest",
        attributes: [.foregroundColor: PhiTheme.textMuted, .font: PhiTheme.ui(12)]))
    }
    return (result, shown, truncated)
  }

  static func lineColor(of line: String) -> NSColor {
    if line.hasPrefix("+++") || line.hasPrefix("---") || line.hasPrefix("diff ") {
      return PhiTheme.textMuted
    }
    if line.hasPrefix("@@") { return PhiTheme.accent }
    if line.hasPrefix("+") { return NSColor(hex: 0x4ADE80) }
    if line.hasPrefix("-") { return NSColor(hex: 0xF87171) }
    return PhiTheme.textPrimary
  }

  private func render(_ bytes: Data) {
    let text = PhiANSIStrip.strip(bytes)
    let rendered = Self.attributed(diffText: text)
    textView.textStorage?.setAttributedString(rendered.text)
    statusLabel.stringValue = rendered.shownLines == 0
      ? "no diff output"
      : rendered.truncated
        ? "\(rendered.shownLines) lines (truncated)"
        : "\(rendered.shownLines) lines"
  }
}

/// Removes ANSI control sequences, keeping the printable text.
enum PhiANSIStrip {
  static func strip(_ bytes: Data) -> String {
    var out: [UInt8] = []
    var index = 0
    let input = [UInt8](bytes)
    while index < input.count {
      let byte = input[index]
      if byte == 0x1B, index + 1 < input.count {
        let next = input[index + 1]
        if next == UInt8(ascii: "[") {
          index += 2
          while index < input.count,
            !(0x40...0x7E).contains(input[index]) {
            index += 1
          }
          index += 1
          continue
        }
        if next == UInt8(ascii: "]") {
          // OSC: swallow until BEL or ST.
          index += 2
          while index < input.count {
            if input[index] == 0x07 { index += 1; break }
            if input[index] == 0x1B, index + 1 < input.count,
              input[index + 1] == UInt8(ascii: "\\") {
              index += 2
              break
            }
            index += 1
          }
          continue
        }
        // ESC with an intermediate byte (ESC ( B charset): swallow the
        // intermediate and its final byte instead of leaking "(B" as text.
        if next == UInt8(ascii: "(") || next == UInt8(ascii: ")")
          || next == UInt8(ascii: "#") {
          index += 3
          continue
        }
      }
      if byte >= 0x20 || byte == 0x0A || byte == 0x09 {
        out.append(byte)
      }
      index += 1
    }
    return String(decoding: out, as: UTF8.self)
  }
}
