import XCTest
@testable import PDFStudio

final class ReadingSizeTests: XCTestCase {
  private var defaults: UserDefaults!
  private let suite = "ReadingSizeTests"

  override func setUp() {
    defaults = UserDefaults(suiteName: suite)
    defaults.removePersistentDomain(forName: suite)
  }

  override func tearDown() {
    defaults.removePersistentDomain(forName: suite)
  }

  func testClampKeepsSizesInRange() {
    XCTAssertEqual(ReadingSize.clamp(4, .markdown), 10)
    XCTAssertEqual(ReadingSize.clamp(99, .markdown), 40)
    XCTAssertEqual(ReadingSize.clamp(18.4, .markdown), 18)
    XCTAssertEqual(ReadingSize.clamp(20, .pdf), 50)
    XCTAssertEqual(ReadingSize.clamp(1000, .pdf), 400)
  }

  func testStepsLandOnTheGrid() {
    XCTAssertEqual(ReadingSize.stepped(17, up: true, .markdown), 18)
    XCTAssertEqual(ReadingSize.stepped(17, up: false, .markdown), 16)
    XCTAssertEqual(ReadingSize.stepped(100, up: true, .pdf), 110)
    XCTAssertEqual(ReadingSize.stepped(100, up: false, .pdf), 90)
    // After a pinch to 137%, the buttons go to the next multiple of 10.
    XCTAssertEqual(ReadingSize.stepped(137, up: true, .pdf), 140)
    XCTAssertEqual(ReadingSize.stepped(137, up: false, .pdf), 130)
    XCTAssertEqual(ReadingSize.stepped(400, up: true, .pdf), 400)
    XCTAssertEqual(ReadingSize.stepped(10, up: false, .markdown), 10)
  }

  func testEachDocumentRemembersItsOwnSize() {
    XCTAssertEqual(ReadingSize.size(for: "book.pdf#300", .pdf, defaults: defaults), 100)
    ReadingSize.save(150, for: "book.pdf#300", .pdf, defaults: defaults)
    ReadingSize.save(22, for: "notes.md", .markdown, defaults: defaults)
    XCTAssertEqual(ReadingSize.size(for: "book.pdf#300", .pdf, defaults: defaults), 150)
    XCTAssertEqual(ReadingSize.size(for: "other.pdf#10", .pdf, defaults: defaults), 100)
    XCTAssertEqual(ReadingSize.size(for: "notes.md", .markdown, defaults: defaults), 22)
    // Same name, different kind: separate sizes.
    XCTAssertEqual(ReadingSize.size(for: "notes.md", .pdf, defaults: defaults), 100)

    ReadingSize.forgetAllDocuments(defaults: defaults)
    XCTAssertEqual(ReadingSize.size(for: "book.pdf#300", .pdf, defaults: defaults), 100)
  }

  func testNewDocumentsUseTheDefault() {
    defaults.set(19.0, forKey: ReadingSize.Kind.markdown.defaultKey)
    XCTAssertEqual(ReadingSize.size(for: "new.md", .markdown, defaults: defaults), 19)
    XCTAssertEqual(ReadingSize.size(for: nil, .markdown, defaults: defaults), 19)
  }

  func testWithoutPerDocumentSizesChangesSetTheDefault() {
    defaults.set(false, forKey: ReadingSize.perDocumentKey)
    ReadingSize.save(130, for: "book.pdf#300", .pdf, defaults: defaults)
    XCTAssertEqual(ReadingSize.defaultSize(.pdf, defaults: defaults), 130)
    XCTAssertEqual(ReadingSize.size(for: "any.pdf#1", .pdf, defaults: defaults), 130)
  }

  func testUnsavedDocumentChangesTheDefault() {
    ReadingSize.save(21, for: nil, .markdown, defaults: defaults)
    XCTAssertEqual(ReadingSize.defaultSize(.markdown, defaults: defaults), 21)
  }

  func testOldMarkdownZoomBecomesTheDefault() {
    defaults.set(1.2, forKey: "mdZoom")
    ReadingSize.migrate(defaults: defaults)
    XCTAssertEqual(ReadingSize.defaultSize(.markdown, defaults: defaults), 20)
    // Runs once: a later default isn't overwritten.
    defaults.set(25.0, forKey: ReadingSize.Kind.markdown.defaultKey)
    ReadingSize.migrate(defaults: defaults)
    XCTAssertEqual(ReadingSize.defaultSize(.markdown, defaults: defaults), 25)
  }
}
