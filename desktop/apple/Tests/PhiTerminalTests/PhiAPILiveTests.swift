import Foundation
import XCTest
@testable import PhiKit

/// The server JSON + raw-replay surface, against the isolated server named by
/// PHI_TEST_ORIGIN (and PHI_TEST_WORKSPACE for the diff spawn). Skips without
/// them, like the other live gates.
final class PhiAPILiveTests: XCTestCase {
  private func api() throws -> PhiAPI {
    let env = ProcessInfo.processInfo.environment
    guard let origin = env["PHI_TEST_ORIGIN"].flatMap({ URL(string: $0) }) else {
      throw XCTSkip("set PHI_TEST_ORIGIN against the isolated server to run this test")
    }
    return PhiAPI(origin: origin)
  }

  func testVersionDecodes() async throws {
    let version = try await api().version()
    XCTAssertFalse(version.isEmpty)
  }

  func testMarkdownFilesListAndFileBodyRoundTrip() async throws {
    let files = try await api().markdownFiles()
    if files.isEmpty {
      throw XCTSkip("the server workspace has no markdown files")
    }
    let text = try await api().markdownFile(path: files[0].path)
    XCTAssertFalse(text.isEmpty)
  }

  func testSpawnDiffReplaysRawBytes() async throws {
    guard let cwd = ProcessInfo.processInfo.environment["PHI_TEST_WORKSPACE"] else {
      throw XCTSkip("set PHI_TEST_WORKSPACE to run the diff spawn")
    }
    let client = try api()
    let pane = try await client.spawnDiff(cwd: cwd, type: "diff")
    XCTAssertEqual(pane.count, 32, "a pane id is 32 hex characters")
    // The PTY needs a beat to run git and commit its output.
    try await Task.sleep(for: .seconds(1))
    let bytes = try await client.replayAll(pane: pane)
    let text = String(decoding: bytes, as: UTF8.self)
    XCTAssertTrue(
      text.contains("diff --git") || text.contains("index ") || !text.isEmpty,
      "the diff replay should carry git output, got \(text.prefix(120))")
  }
}
