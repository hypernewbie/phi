import Foundation
import XCTest

@testable import PhiSwiftTermSpike

/// The saved-server model behind the rail: the desktop's stable Greek glyphs,
/// the persisted origin list, and the add-server picker's validation.
final class PhiServersTests: XCTestCase {
  private var defaults: UserDefaults!
  private var suiteName: String!

  override func setUpWithError() throws {
    suiteName = "phi-servers-\(UUID().uuidString)"
    defaults = UserDefaults(suiteName: suiteName)
    defaults.removePersistentDomain(forName: suiteName)
  }

  override func tearDownWithError() throws {
    defaults.removePersistentDomain(forName: suiteName)
    defaults = nil
    suiteName = nil
  }

  // MARK: - Canonical hostname

  /// The desktop feeds bare observed hostnames (`profile.hostname`), and the
  /// scheme/port strips are defensive. IPv6 keeps its colons.
  func testCanonicalHostnameStripsSchemePortAndLocalSuffix() {
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("myserver.local"), "MYSERVER")
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("Hyperion.Example"), "HYPERION.EXAMPLE")
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("10.0.0.2"), "10.0.0.2")
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("  host.ts.net "), "HOST.TS.NET")
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("host.ts.net:7070"), "HOST.TS.NET")
    XCTAssertEqual(PhiServerGlyph.canonicalHostname("[::1]"), "[::1]")
  }

  // MARK: - Glyphs

  func testGlyphsAreStableAndExcludeTheBrandMark() {
    let glyph = PhiServerGlyph.glyph(for: "hyperion.example.ts.net")
    XCTAssertEqual(PhiServerGlyph.glyph(for: "hyperion.example.ts.net"), glyph)
    XCTAssertEqual(
      PhiServerGlyph.glyph(for: "http://HYPERION.example.ts.net:7070"), glyph,
      "the glyph derives from the canonical hostname, not the raw origin")
    XCTAssertFalse(
      PhiServerGlyph.pool.contains("Φ") || PhiServerGlyph.pool.contains("φ"),
      "the brand mark must stay out of the glyph pool")
    XCTAssertEqual(
      PhiServerGlyph.glyph(for: "hyperion.example.ts.net", used: []), glyph,
      "an empty rail never collides")
    // The origin path canonicalizes through URL.host, so a port never changes
    // the glyph.
    let origin = URL(string: "http://hyperion.example.ts.net:7070")!
    XCTAssertEqual(PhiServerGlyph.glyph(for: origin), glyph)
  }

  func testACollisionFallsBackToTheCounterpartThenNumeralMarks() {
    let base = PhiServerGlyph.glyph(for: "collision.test")
    let swapped = PhiServerGlyph.counterpart[base] ?? base
    XCTAssertEqual(
      PhiServerGlyph.glyph(for: "collision.test", used: [base]), swapped,
      "a collision first tries the case counterpart")
    let marked = PhiServerGlyph.glyph(for: "collision.test", used: [base, swapped])
    XCTAssertTrue(
      marked.hasPrefix(base) && marked.contains("ʹ"),
      "the last resort appends Greek numeral marks, got \(marked)")
    // The marks grow until a free glyph appears.
    XCTAssertEqual(
      PhiServerGlyph.glyph(
        for: "collision.test",
        used: [base, swapped, base + "ʹ", base + "ʹʹ"]),
      base + "ʹʹʹ")
  }

  // MARK: - Store

  @MainActor
  func testStoreAddsSelectsAndPersistsAcrossInstances() {
    let first = URL(string: "http://127.0.0.1:17071")!
    let second = URL(string: "http://hyperion:7070")!
    let store = PhiServerStore(defaults: defaults)
    XCTAssertTrue(store.servers.isEmpty)

    XCTAssertTrue(store.add(first), "a new server is added")
    XCTAssertFalse(store.add(first), "re-adding keeps one entry")
    store.add(second)
    XCTAssertEqual(store.servers, [first, second])
    XCTAssertEqual(store.active, second, "an added server becomes the active chip")

    store.select(first)
    XCTAssertEqual(store.active, first)

    let reloaded = PhiServerStore(defaults: defaults)
    XCTAssertEqual(reloaded.servers, [first, second])
    XCTAssertEqual(reloaded.active, first)
  }

  @MainActor
  func testStoreSelectsAnUnknownServerByAddingIt() {
    let store = PhiServerStore(defaults: defaults)
    let origin = URL(string: "http://later:7070")!
    store.select(origin)
    XCTAssertEqual(store.servers, [origin])
    XCTAssertEqual(store.active, origin)
  }

  @MainActor
  func testStoreChangeNotifiesItsObserver() {
    let store = PhiServerStore(defaults: defaults)
    var changes = 0
    store.onChange = { changes += 1 }
    store.add(URL(string: "http://127.0.0.1:17071")!)
    store.select(URL(string: "http://127.0.0.1:17071")!)
    XCTAssertEqual(changes, 2, "add and select both persist")
  }

  // MARK: - Picker

  @MainActor
  func testPickerRejectsNonOriginsAndAcceptsAValidServer() throws {
    let picker = PhiServerPickerWindow()
    var added: URL?
    picker.onAdd = { added = $0 }

    picker.field.stringValue = "not a server"
    picker.addButton.performClick(nil)
    XCTAssertNil(added, "a rejected address must not reach onAdd")
    XCTAssertFalse(picker.errorLabel.isHidden, "the rejection must be visible")

    picker.field.stringValue = "http://127.0.0.1:17071"
    picker.addButton.performClick(nil)
    XCTAssertEqual(added, URL(string: "http://127.0.0.1:17071"))
    XCTAssertTrue(picker.errorLabel.isHidden)
    XCTAssertEqual(picker.field.stringValue, "", "an accepted address clears the field")
  }

  @MainActor
  func testPickerCancelClearsTheError() {
    let picker = PhiServerPickerWindow()
    var added: URL?
    picker.onAdd = { added = $0 }

    picker.field.stringValue = "nope"
    picker.addButton.performClick(nil)
    XCTAssertFalse(picker.errorLabel.isHidden)
    picker.cancelButton.performClick(nil)
    XCTAssertTrue(picker.errorLabel.isHidden, "cancel hides the rejection")
    XCTAssertNil(added)
  }
}
