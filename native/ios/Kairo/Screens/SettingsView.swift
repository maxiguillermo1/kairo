import SwiftUI
import UniformTypeIdentifiers

/// What Kairo holds and what to do with all of it: export it, bring in an export, or clear it.
struct SettingsView: View {
    @Environment(Timeline.self) private var timeline
    @Environment(PrivacyLock.self) private var lock
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var picking = false
    @State private var reading = false
    @State private var outcome: Outcome?
    @State private var exportFile: ExportFile?
    @State private var making = false
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    private struct Outcome: Identifiable {
        let id = UUID()
        let read: Bool
        let words: String
        var title: String?
    }

    private var version: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let revision = Bundle.main.object(forInfoDictionaryKey: "KairoRevision") as? String ?? ""
        return revision.isEmpty ? short : "\(short) (\(revision))"
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Your days, reminders, habits and photos are kept on this iPhone. Kairo sends nothing anywhere. Steps, if you turn them on, are read from Health on this iPhone and never kept.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } header: {
                    Text("Your data")
                }

                Section {
                    Button {
                        makeExport()
                    } label: {
                        HStack {
                            Text("Export My Data")
                            Spacer()
                            if making { ProgressView() }
                        }
                    }
                    .disabled(making || reading)
                } footer: {
                    Text("A file of your days, habits and reminders, to keep wherever you choose. Any Kairo can read it back in. Photos stay on this iPhone, and goals are not in the file yet.")
                }

                Section {
                    Button {
                        chooseFile()
                    } label: {
                        HStack {
                            Text("Bring In a Kairo Export")
                            Spacer()
                            if reading { ProgressView() }
                        }
                    }
                    .disabled(reading)
                } footer: {
                    Text("In the old Kairo, open Settings, tap Export My Data and save the file. Then choose it here. Its days, habits and reminders are added to what is here. Where both have the same day, the newer change is kept. Goals are not read in yet.")
                }

                Section {
                    Button("Clear All Data", role: .destructive) { confirming = true }
                } footer: {
                    Text("Removes every day, reminder, habit and photo from Kairo on this iPhone. Your photo library is not changed.")
                }

                Section {
                    Toggle("Lock with \(lock.method)", isOn: Binding(
                        get: { lock.enabled },
                        set: { on in
                            Task {
                                if let failure = await lock.set(on) {
                                    outcome = Outcome(read: false, words: failure, title: "Kairo was not locked")
                                }
                            }
                        }
                    ))
                } footer: {
                    Text("Kairo asks each time you come back to it, and the app switcher shows none of your days.")
                }

                Section {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases, id: \.self) { choice in
                            Text(choice.name).tag(choice)
                        }
                    }
                }

                Section {
                    Link("Privacy Policy", destination: URL(string: "https://github.com/maxiguillermo1/kairo/blob/main/docs/PRIVACY.md")!)
                    LabeledContent("Version", value: version)
                } header: {
                    Text("About")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .disabled(reading)
                }
            }
            // Open until the file is read and what it did is shown: closing sooner lost the answer.
            .interactiveDismissDisabled(reading)
            .showsProblems()
            .confirmationDialog("Clear all data?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Clear Everything", role: .destructive) {
                    timeline.clearAll()
                    dismiss()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This cannot be undone.")
            }
            .fileImporter(isPresented: $picking, allowedContentTypes: [.json]) { picked in
                switch picked {
                case .success(let url):
                    read(url)
                case .failure(let error):
                    outcome = Outcome(read: false, words: error.localizedDescription)
                }
            }
            .fileExporter(
                isPresented: Binding(get: { exportFile != nil }, set: { if !$0 { exportFile = nil } }),
                document: exportFile,
                contentType: .json,
                defaultFilename: "Kairo \(DayKey.key(for: Date()))"
            ) { saved in
                if case .failure(let error) = saved {
                    outcome = Outcome(read: false, words: error.localizedDescription)
                }
            }
            .alert(item: $outcome) { outcome in
                Alert(
                    title: Text(outcome.title ?? (outcome.read ? "Export read in" : "That file was not read in")),
                    message: Text(outcome.words),
                    dismissButton: .default(Text("OK"))
                )
            }
        }
    }

    private func chooseFile() {
        #if DEBUG
        // A UI test cannot drive the system's file picker, so it hands the file's text over instead.
        if let text = ProcessInfo.processInfo.environment["KAIRO_IMPORT_TEXT"] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("export-under-test.json")
            do {
                try Data(text.utf8).write(to: url)
                read(url)
            } catch {
                outcome = Outcome(read: false, words: error.localizedDescription)
            }
            return
        }
        #endif
        picking = true
    }

    private func makeExport() {
        making = true
        Task {
            defer { making = false }
            guard let text = await timeline.exportData() else { return }
            #if DEBUG
            // A UI test cannot drive the system's save sheet, so it reads the file straight back in.
            if ProcessInfo.processInfo.environment["KAIRO_EXPORT_READ_BACK"] != nil {
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("export-read-back.json")
                do {
                    try Data(text.utf8).write(to: url)
                    read(url)
                } catch {
                    outcome = Outcome(read: false, words: error.localizedDescription)
                }
                return
            }
            #endif
            exportFile = ExportFile(text: text)
        }
    }

    private func read(_ url: URL) {
        reading = true
        Task {
            let result = await timeline.importExport(from: url)
            reading = false
            outcome = Outcome(read: result.read, words: result.words)
        }
    }
}

/// Export My Data's text, handed to the system's save sheet. Nothing is written until the person
/// picks where it goes.
struct ExportFile: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let text: String

    init(text: String) {
        self.text = text
    }

    init(configuration: ReadConfiguration) throws {
        text = String(decoding: configuration.file.regularFileContents ?? Data(), as: UTF8.self)
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}
