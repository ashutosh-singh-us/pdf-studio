import Foundation

/// How big the reading text is. Markdown text reflows, so it has a point size. PDF pages have a fixed
/// layout, so they get bigger by zooming: a percentage of the page width (100 = page fits the width).
/// Each document remembers its own size; Reading Settings holds the defaults for new documents.
enum ReadingSize {
  enum Kind: String {
    case markdown, pdf

    var range: ClosedRange<Double> { self == .markdown ? 10...40 : 50...400 }
    var step: Double { self == .markdown ? 1 : 10 }
    var unit: String { self == .markdown ? "pt" : "%" }
    var factoryDefault: Double { self == .markdown ? ReadingSize.markdownBase : 100 }
    var defaultKey: String { "readingSize.default.\(rawValue)" }
  }

  /// The body text size in markdown.html at zoom 1.
  static let markdownBase = 17.0
  /// The Markdown source editor's text size when the preview is at `markdownBase`.
  static let editorBase = 15.0

  static let perDocumentKey = "readingSize.perDocument"
  static let showControlKey = "readingSize.showControl"
  private static let documentsKey = "readingSize.documents"
  private static let limit = 300

  static func clamp(_ value: Double, _ kind: Kind) -> Double {
    min(max(value.rounded(), kind.range.lowerBound), kind.range.upperBound)
  }

  /// One step up or down, landing on a multiple of the step (137% goes to 140% or 130%).
  static func stepped(_ value: Double, up: Bool, _ kind: Kind) -> Double {
    let s = kind.step, q = value / s
    let next = up ? ((q + 1e-6).rounded(.down) + 1) * s : ((q - 1e-6).rounded(.up) - 1) * s
    return clamp(next, kind)
  }

  static func defaultSize(_ kind: Kind, defaults: UserDefaults = .standard) -> Double {
    let v = defaults.double(forKey: kind.defaultKey)
    return v > 0 ? clamp(v, kind) : kind.factoryDefault
  }

  /// The size to open a document at: its own if it has one, else the default.
  static func size(for documentKey: String?, _ kind: Kind, defaults: UserDefaults = .standard) -> Double {
    if perDocumentEnabled(defaults), let documentKey, let saved = all(defaults)[storeKey(documentKey, kind)] {
      return clamp(saved.value, kind)
    }
    return defaultSize(kind, defaults: defaults)
  }

  /// Remembers a size you chose while reading: for this document, or as the default when
  /// "Remember size for each document" is off (or the document has no name yet).
  static func save(_ value: Double, for documentKey: String?, _ kind: Kind, defaults: UserDefaults = .standard) {
    let v = clamp(value, kind)
    guard perDocumentEnabled(defaults), let documentKey else {
      defaults.set(v, forKey: kind.defaultKey)
      return
    }
    var sizes = all(defaults)
    sizes[storeKey(documentKey, kind)] = Entry(value: v, date: Date())
    if sizes.count > limit {
      for old in sizes.sorted(by: { $0.value.date < $1.value.date }).prefix(sizes.count - limit) { sizes[old.key] = nil }
    }
    if let data = try? JSONEncoder().encode(sizes) { defaults.set(data, forKey: documentsKey) }
  }

  static func forgetAllDocuments(defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: documentsKey)
  }

  /// Before version 1.0.1 Markdown had one size for everything, stored as a zoom factor.
  static func migrate(defaults: UserDefaults = .standard) {
    guard defaults.object(forKey: Kind.markdown.defaultKey) == nil else { return }
    let zoom = defaults.double(forKey: "mdZoom")
    if zoom > 0 { defaults.set(clamp(markdownBase * zoom, .markdown), forKey: Kind.markdown.defaultKey) }
  }

  // MARK: - Storage

  private struct Entry: Codable {
    let value: Double
    let date: Date
  }

  private static func storeKey(_ documentKey: String, _ kind: Kind) -> String { "\(kind.rawValue):\(documentKey)" }

  private static func perDocumentEnabled(_ defaults: UserDefaults) -> Bool {
    defaults.object(forKey: perDocumentKey) as? Bool ?? true
  }

  private static func all(_ defaults: UserDefaults) -> [String: Entry] {
    guard let data = defaults.data(forKey: documentsKey) else { return [:] }
    return (try? JSONDecoder().decode([String: Entry].self, from: data)) ?? [:]
  }
}
