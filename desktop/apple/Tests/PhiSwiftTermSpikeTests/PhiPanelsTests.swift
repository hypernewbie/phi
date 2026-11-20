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

      A **bold** *italic* `code` and a [link](https://example.com).

      ## Section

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
      "<h1>Title</h1>", "<h2>Section</h2>", "<strong>bold</strong>", "<em>italic</em>",
      "<code>code</code>", "<a href=\"https://example.com\">link</a>",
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
    XCTAssertTrue(html.contains(#"<img alt="pic" src="asset:./img.png">"#))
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
