import SwiftUI
import UniformTypeIdentifiers

/// What Kairo holds and the two things to do with all of it: bring in the old app's days, and Clear All Data.
struct SettingsView: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var picking = false
    @State private var reading = false
    @State private var outcome: Outcome?
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    private struct Outcome: Identifiable {
        let id = UUID()
        let read: Bool
        let words: String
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
            .alert(item: $outcome) { outcome in
                Alert(
                    title: Text(outcome.read ? "Export read in" : "That file was not read in"),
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

    private func read(_ url: URL) {
        reading = true
        Task {
            let result = await timeline.importExport(from: url)
            reading = false
            outcome = Outcome(read: result.read, words: result.words)
        }
    }
}
