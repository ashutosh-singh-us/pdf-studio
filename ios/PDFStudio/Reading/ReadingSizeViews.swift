import SwiftUI

/// A size you can type, or change with the down and up buttons (hold to repeat).
struct SizeField: View {
  @Binding var value: Double
  let kind: ReadingSize.Kind
  var label = "Text size"

  @FocusState private var editing: Bool
  @State private var text = ""

  var body: some View {
    HStack(spacing: 2) {
      Button { value = ReadingSize.stepped(value, up: false, kind) } label: {
        Image(systemName: "chevron.down").frame(width: 34, height: 34)
      }
      .buttonRepeatBehavior(.enabled)
      .disabled(value <= kind.range.lowerBound)
      .accessibilityLabel("Smaller")

      HStack(spacing: 2) {
        TextField(label, text: $text)
          .keyboardType(.numberPad)
          .multilineTextAlignment(.trailing)
          .font(.body.monospacedDigit())
          .frame(width: 40)
          .focused($editing)
          .accessibilityLabel("\(label), \(kind.unit == "pt" ? "points" : "percent")")
        Text(kind.unit).font(.footnote).foregroundStyle(.secondary).accessibilityHidden(true)
      }
      .contentShape(Rectangle())
      .onTapGesture { editing = true }

      Button { value = ReadingSize.stepped(value, up: true, kind) } label: {
        Image(systemName: "chevron.up").frame(width: 34, height: 34)
      }
      .buttonRepeatBehavior(.enabled)
      .disabled(value >= kind.range.upperBound)
      .accessibilityLabel("Larger")
    }
    .buttonStyle(.borderless)
    .onAppear { text = format(value) }
    .onChange(of: value) { _, v in if !editing { text = format(v) } }
    .onChange(of: editing) { _, now in if !now { commit() } }
  }

  private func commit() {
    if let typed = Double(text.trimmingCharacters(in: .whitespaces)) { value = ReadingSize.clamp(typed, kind) }
    text = format(value)
  }

  private func format(_ v: Double) -> String { String(Int(v.rounded())) }
}

/// The text size control shown under the document while you read.
struct ReadingSizeBar: View {
  @Binding var value: Double
  let kind: ReadingSize.Kind
  let close: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: "textformat.size").foregroundStyle(.secondary).accessibilityHidden(true)
      Text(kind == .markdown ? "Text size" : "Zoom").font(.subheadline).foregroundStyle(.secondary)
      Spacer(minLength: 0)
      SizeField(value: $value, kind: kind, label: kind == .markdown ? "Text size" : "Zoom")
      Button(action: close) {
        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.secondary)
      }
      .buttonStyle(.borderless)
      .accessibilityLabel("Hide text size")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 4)
    .frame(maxWidth: .infinity)
    .background(.bar)
    .overlay(alignment: .top) { Divider() }
  }
}

/// Reading Settings: default sizes for documents you haven't sized yet.
struct ReadingSettingsView: View {
  @Environment(\.dismiss) private var dismiss
  @AppStorage(ReadingSize.Kind.markdown.defaultKey) private var markdownDefault = ReadingSize.Kind.markdown.factoryDefault
  @AppStorage(ReadingSize.Kind.pdf.defaultKey) private var pdfDefault = ReadingSize.Kind.pdf.factoryDefault
  @AppStorage(ReadingSize.perDocumentKey) private var perDocument = true
  @AppStorage(ReadingSize.showControlKey) private var showControl = false
  @State private var forgot = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          LabeledContent("Markdown text") { SizeField(value: $markdownDefault, kind: .markdown) }
          LabeledContent("PDF zoom") { SizeField(value: $pdfDefault, kind: .pdf, label: "Zoom") }
        } header: {
          Text("Default size")
        } footer: {
          Text("PDF pages have a fixed layout, so their text gets bigger by zooming in. At 100% the page fits the screen width; above that, scroll sideways to see the whole page.")
        }

        Section {
          Toggle("Remember size for each document", isOn: $perDocument)
          Toggle("Show text size while reading", isOn: $showControl)
        } footer: {
          Text(perDocument
               ? "Changing the size while reading sets it for that document only."
               : "Changing the size while reading changes the default.")
        }

        Section {
          Button(forgot ? "Sizes Forgotten" : "Forget Sizes for All Documents", role: .destructive) {
            ReadingSize.forgetAllDocuments()
            forgot = true
          }
          .disabled(forgot)
        }
      }
      .navigationTitle("Reading Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        KeyboardDoneButton()
      }
    }
    .presentationDetents([.medium, .large])
  }
}

/// Hides the number keyboard (it has no return key).
struct KeyboardDoneButton: ToolbarContent {
  var body: some ToolbarContent {
    ToolbarItemGroup(placement: .keyboard) {
      Spacer()
      Button("Done") { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }
  }
}
