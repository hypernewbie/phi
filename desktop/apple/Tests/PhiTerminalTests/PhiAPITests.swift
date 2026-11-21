import Foundation
import PhiTerminal
import XCTest
@testable import PhiKit

final class PhiAPITests: XCTestCase {
  func testPostReplyStopsReadingAnOversizedChunkedBody() async throws {
    let fixture = FixtureHTTP(body: Data(repeating: 120, count: 32 << 10), chunks: 32)
    defer { fixture.close() }
    let (bytes, response) = try await fixture.session.bytes(from: fixture.origin)
    let api = PhiAPI(origin: fixture.origin)
    do {
      _ = try await PhiAPI.decodePostJSONResponse(
        bytes, response: response, path: "/api/diff", auth: api.auth, maxBytes: 64)
      XCTFail("oversized POST reply was accepted")
    } catch PaneWireError.protocolViolation {
      // The POST decoder enforces the streaming response bound.
    } catch {
      XCTFail("wrong oversized-response failure: \(error)")
    }
    let deadline = ContinuousClock.now + .seconds(2)
    while fixture.stops == 0, ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertGreaterThan(fixture.stops, 0)
    XCTAssertLessThan(fixture.delivered, fixture.chunks)
  }

  func testReplayPagesAreCappedWithoutAppendingAPartialPage() throws {
    var collected = Data([0, 1])
    try PhiAPI.appendReplayPage(Data([2, 3]), to: &collected, limit: 4)
    XCTAssertEqual(collected, Data([0, 1, 2, 3]))

    XCTAssertThrowsError(
      try PhiAPI.appendReplayPage(Data([4]), to: &collected, limit: 4)
    ) { error in
      XCTAssertEqual(error as? PhiAPIError, .replayLimitExceeded(4))
    }
    XCTAssertEqual(collected, Data([0, 1, 2, 3]), "the rejected page must not be appended")
  }
}
