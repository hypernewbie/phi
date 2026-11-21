import Foundation
import XCTest
@testable import PhiKit

final class PhiAPITests: XCTestCase {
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
