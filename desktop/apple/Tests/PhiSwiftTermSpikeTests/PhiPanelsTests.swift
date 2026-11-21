import Foundation
import PhiKit
import XCTest

@testable import PhiSwiftTermSpike

/// The markdown viewer's renderer, the ANSI stripper behind the diff viewer,
/// and the session timestamp decoding.
final class PhiPanelsTests: XCTestCase {
  func testMarkdownRendersHeadingsListsCodeAndQuotes() throws {
    let markdown = """
      # Title

      A **bold** *italic* `code` and a [link](https://example.com) and
      [a **bold** `code` link](https://example.com).

      ## Section

      #### Subsection

      - one
      - two

      1. first
      2. second

      > quoted

      ```

      plain()

      ```

      ---
      """
    let html = PhiMarkdownHTML.render(markdown, api: PhiAPI(
      origin: URL(string: "http://127.0.0.1:7070")!), basePath: "/tmp")
    for needle in [
      "<h1>Title</h1>", "<h2>Section</h2>", "<h3>Subsection</h3>",
      "<strong>bold</strong>", "<em>italic</em>",
      "<code>code</code>", "<a href=\"https://example.com\">link</a>",
      "<a href=\"https://example.com\">a <strong>bold</strong> <code>code</code> link</a>",
      "<ul>", "<li>one</li>", "<ol>", "<li>first</li>",
      "<blockquote>quoted</blockquote>", "<pre><code>", "plain()", "</code></pre>", "<hr>",
    ] {
      XCTAssertTrue(html.contains(needle), "missing \(needle) in \(html)")
    }
    XCTAssertFalse(html.contains("**bold**"))
  }

  func testMarkdownEscapesHTMLAndMarksImages() {
    let html = PhiMarkdownHTML.render(
      "<script>alert(1)</script> ![pic](./img.png)", api: PhiAPI(
        origin: URL(string: "http://127.0.0.1:7070")!), basePath: "/tmp")
    XCTAssertFalse(html.contains("<script>"), "raw HTML must be escaped")
    XCTAssertTrue(html.contains("&lt;script&gt;"))
    // The local image resolves against the markdown file's directory.
    XCTAssertTrue(html.contains(#"<img alt="pic""#), html)
    XCTAssertTrue(
      html.contains(#"src="http://127.0.0.1:7070/api/markdown/asset?path=/tmp/./img.png""#), html)
  }

  /// Images resolve through the server asset endpoint, joining the file's
  /// directory; this is what makes pictures show at all.
  func testImageSourcesResolveThroughTheAssetEndpoint() {
    let html = PhiMarkdownHTML.render(
      "![shot](./img/deep.png)", api: PhiAPI(
        origin: URL(string: "http://127.0.0.1:7070")!), basePath: "/w/notes")
    XCTAssertTrue(
      html.contains(#"src="http://127.0.0.1:7070/api/markdown/asset?path=/w/notes/./img/deep.png""#),
      html)
  }

  /// HTML attribute boundaries and active schemes must not be controllable
  /// from markdown destinations.
  func testMarkdownDestinationsCannotInjectAttributesOrActiveSchemes() {
    let html = PhiMarkdownHTML.render(
      #"[run](javascript:alert(1)) ![photo](pic.png" onerror="alert(1))"#,
      api: PhiAPI(origin: URL(string: "http://127.0.0.1:7070")!), basePath: "/w/notes")
    XCTAssertFalse(html.contains("javascript:"), html)
    XCTAssertFalse(html.contains(#"" onerror=""#), html)
    XCTAssertFalse(html.contains(#"<a href="javascript:"#), html)
    XCTAssertTrue(html.contains("<img alt=\"photo\""), html)

    let remote = PhiMarkdownHTML.render(
      "![remote](https://example.com/pic.png)",
      api: PhiAPI(origin: URL(string: "http://127.0.0.1:7070")!), basePath: "/w/notes")
    XCTAssertTrue(remote.contains(#"src="https://example.com/pic.png""#), remote)
  }

  /// A decimal-leading paragraph is prose, not a numbered list.
  func testDecimalLeadingParagraphsStayParagraphs() {
    let html = PhiMarkdownHTML.render(
      "3.14 is pi\n\n1. real item", api: PhiAPI(
        origin: URL(string: "http://127.0.0.1:7070")!), basePath: "")
    XCTAssertTrue(html.contains("<p>3.14 is pi</p>"))
    XCTAssertTrue(html.contains("<li>real item</li>"))
    XCTAssertFalse(html.contains("<li>4 is pi"))
  }

  /// ESC with an intermediate byte (charset selection) leaves no "(B" litter.
  func testANSIStripSwallowsIntermediateEscapes() {
    let bytes = Data("\u{1B}(Bplain \u{1B})0text\u{1B}#8".utf8)
    XCTAssertEqual(PhiANSIStrip.strip(bytes), "plain text")
  }

  /// A huge changeset renders bounded, with a truncation notice.
  @MainActor
  func testDiffRenderingCapsAtTheLineLimit() throws {
    let huge = (0..<PhiDiffViewer.maximumRenderedLines + 500)
      .map { $0 % 3 == 0 ? "+ added \($0)" : " context \($0)" }
      .joined(separator: "\n")
    let rendered = PhiDiffViewer.attributed(diffText: huge)
    XCTAssertTrue(rendered.truncated)
    XCTAssertEqual(rendered.shownLines, PhiDiffViewer.maximumRenderedLines)
    let out = rendered.text.string
    XCTAssertTrue(out.contains("lines shown; open the diff pane"))
    XCTAssertFalse(out.contains("added \(PhiDiffViewer.maximumRenderedLines + 499)"))

    let empty = PhiDiffViewer.attributed(diffText: "")
    XCTAssertEqual(empty.shownLines, 0)
    XCTAssertFalse(empty.truncated)
    XCTAssertTrue(empty.text.string.isEmpty)

    let small = PhiDiffViewer.attributed(diffText: "+ one\n- two\n@@ hunk @@")
    XCTAssertFalse(small.truncated)
    XCTAssertEqual(small.shownLines, 3)
    XCTAssertTrue(small.text.string.hasPrefix("+ one\n"))
  }

  func testANSIStripRemovesControlSequencesAndKeepsText() {
    let bytes = Data("\u{1B}[31m-red\u{1B}[0m plain\u{1B}[2J\u{1B}[?25l\n\u{1B}]0;title\u{07}ok\r\n".utf8)
    XCTAssertEqual(PhiANSIStrip.strip(bytes), "-red plain\nok\n")
  }

  func testSessionDecodesRFC3339WithAndWithoutFractionalSeconds() throws {
    let decoder = JSONDecoder()
    let plain = """
      [{"id":"a","title":"t","cwd":"/w","coder":"pi","time_updated":"2026-11-20T10:03:00+11:00"}]
      """
    let fractional = """
      [{"id":"a","title":"t","cwd":"/w","coder":"pi","time_updated":"2026-11-20T10:03:00.25+11:00"}]
      """
    let expected = ISO8601DateFormatter().date(from: "2026-11-20T10:03:00+11:00")!
      .timeIntervalSince1970
    for body in [plain, fractional] {
      let sessions = try decoder.decode([PhiSession].self, from: Data(body.utf8))
      XCTAssertEqual(sessions.count, 1)
      XCTAssertEqual(
        sessions[0].timeUpdated.timeIntervalSince1970, expected, accuracy: 0.3)
    }
    let broken = """
      [{"id":"a","title":"t","cwd":"/w","coder":"pi","time_updated":"not a date"}]
      """
    XCTAssertThrowsError(try decoder.decode([PhiSession].self, from: Data(broken.utf8)))
  }
}
