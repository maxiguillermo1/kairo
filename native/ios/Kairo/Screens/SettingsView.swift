import SwiftUI
import UniformTypeIdentifiers

/// What Kairo holds and what to do with all of it: export it, bring in an export, or clear it.
struct SettingsView: View {
    @Environment(Timeline.self) private var timeline
    @Environment(PrivacyLock.self) private var lock
    @Environment(\.pages) private var pages
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var picking = false
    @State private var reading = false
    @State private var clearing = false
    @State private var outcome: Outcome?
    @State private var exportFile: ExportFile?
    @State private var making = false
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    @AppStorage(MoodPalette.key) private var palette = MoodPalette.current
    @AppStorage(KairoTwo.key) private var kairoTwo = false
    @AppStorage(Prototype.key) private var prototype = false
    @AppStorage(Pages.key) private var pagesChosen = Pages.byDefault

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
                    Toggle("Lock with \(lock.method)", isOn: Binding(
                        get: { lock.enabled },
                        set: { on in
                            Task {
                                if let failure = await lock.set(on) {
                                    outcome = Outcome(read: false, words: failure, title: on ? "Kairo was not locked" : "The lock is still on")
                                }
                            }
                        }
                    ))
                } footer: {
                    Text("Kairo asks each time you come back to it, and the app switcher shows none of your days.").foregroundStyle(Color.quiet)
                }

                Section {
                    EveningReminderRows()
                    #if DEBUG
                    if UserDefaults.standard.bool(forKey: "KairoProbe") {
                        HeldEvenings()
                        WidgetProbe()
                    }
                    #endif
                } footer: {
                    Text(EveningReminderRows.promise).foregroundStyle(Color.quiet)
                }

                Section {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases, id: \.self) { choice in
                            Text(choice.name).tag(choice)
                        }
                    }
                    NavigationLink {
                        PaletteChooser()
                    } label: {
                        LabeledContent("Colors") {
                            PaletteDots(palette: palette)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(palette.name)
                        }
                    }
                    // The new look is drawn on that one's paper, so there is nothing to choose.
                    if !pages { Toggle("Kairo 2 Look", isOn: $kairoTwo) }
                } footer: {
                    if !pages { Text("A quiet page where the moods are the only color.").foregroundStyle(Color.quiet) }
                }

                // Compiled in for Debug builds and Maxi's own phone only (`Prototype.offered`): the
                // build testers get has neither the switch nor its words (`testflight.sh` looks).
                #if DEBUG || KAIRO_OWNER
                Section {
                    Toggle("New Look", isOn: $pagesChosen)
                } footer: {
                    Text("The redesign being worked on, on your own days. It changes how Kairo looks and nothing it keeps. Off is the look you had.").foregroundStyle(Color.quiet)
                }
                Section {
                    Toggle("Prototype Mode", isOn: $prototype)
                } footer: {
                    Text("Kairo after years of use, with a made-up person's days since 2010. Your own days are kept apart and are not touched.").foregroundStyle(Color.quiet)
                }
                #endif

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
                    Button {
                        chooseFile()
                    } label: {
                        HStack {
                            Text("Bring In a Kairo Export")
                            Spacer()
                            if reading { ProgressView() }
                        }
                    }
                    // The made-up store is not a place for the person's own days.
                    .disabled(reading || Prototype.on)
                } header: {
                    SectionTitle("Your data")
                } footer: {
                    Text("Everything stays on this iPhone; Kairo sends nothing anywhere. An export holds your days, habits, reminders and goals, and photos stay here. Bringing one in keeps the newer change of any day both have. Steps are read from Health and never kept.").foregroundStyle(Color.quiet)
                }

                Section {
                    Button(role: .destructive) { confirming = true } label: {
                        Text("Clear All Data").foregroundStyle(Color.alarm)
                    }
                } footer: {
                    Text("Removes every day, reminder, habit, goal and photo from Kairo on this iPhone. Your photo library is not changed.").foregroundStyle(Color.quiet)
                }

                Section {
                    Link("Privacy Policy", destination: URL(string: "https://github.com/maxiguillermo1/kairo/blob/main/docs/PRIVACY.md")!)
                    LabeledContent("Version", value: version)
                } header: {
                    SectionTitle("About")
                }
            }
            .font(.subheadline)
            .listSectionSpacing(.compact)
            .environment(\.defaultMinListRowHeight, Page.target)
            .contentMargins(.top, Space.xs, for: .scrollContent)
            .navigationTitle("Settings".quiet(kairoTwo))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .disabled(reading || clearing)
                }
            }
            // Open until the file is read and what it did is shown: closing sooner lost the answer.
            .interactiveDismissDisabled(reading || clearing)
            .showsProblems()
            .confirmationDialog("Clear all data?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Clear Everything", role: .destructive) {
                    clearing = true
                    Task {
                        let cleared = await timeline.clearAll()
                        clearing = false
                        // One that did not finish says so here, over Settings, and Settings stays.
                        if cleared { dismiss() }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(Prototype.on ? "This clears the made-up days. Your own days are not touched." : "This cannot be undone.")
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
                defaultFilename: "Kairo \(Prototype.on ? "made-up days " : "")\(DayKey.key(for: Clock.now))"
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

#if DEBUG
/// What the widgets' file holds, read when Settings opens, for a UI test: how many days of the
/// month carry a mood. The file is the one the widgets draw from, so this is what they would show.
private struct WidgetProbe: View {
    var body: some View {
        let held = WidgetSnapshot.read()
        Text(held.map { "Widgets hold \($0.days.count) days with a mood" } ?? "Widgets hold nothing")
            .accessibilityIdentifier("widget-probe")
    }
}

/// What iOS holds for the evenings to come, read again each second for a UI test.
private struct HeldEvenings: View {
    @State private var held = ""

    var body: some View {
        Text(held)
            .task {
                while !Task.isCancelled {
                    held = await EveningReminder.held()
                    try? await Task.sleep(for: .seconds(1))
                }
            }
    }
}
#endif

/// Settings → Colors: the five palettes, one checked.
private struct PaletteChooser: View {
    @AppStorage(MoodPalette.key) private var palette = MoodPalette.current
    @Environment(\.kairoTwo) private var two

    var body: some View {
        List {
            Section {
                Picker("Colors", selection: $palette) {
                    ForEach(MoodPalette.allCases) { choice in
                        PaletteRow(palette: choice).tag(choice)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } footer: {
                Text("How each day's mood is colored, on the year, in the journal, in widgets and in a shared year.").foregroundStyle(Color.quiet)
            }
        }
        .font(.subheadline)
        .contentMargins(.top, Space.xs, for: .scrollContent)
        .navigationTitle("Colors".quiet(two))
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.selection, trigger: palette)
    }
}

/// A palette's six moods, best first.
private struct PaletteDots: View {
    let palette: MoodPalette

    var body: some View {
        HStack(spacing: 3) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                Circle()
                    .fill(grade.bloom(in: palette))
                    .frame(width: 14, height: 14)
            }
        }
    }
}

/// One palette to choose: its moods beside its name.
private struct PaletteRow: View {
    let palette: MoodPalette

    var body: some View {
        HStack(spacing: 12) {
            PaletteDots(palette: palette)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(palette.name)
                Text(palette.detail)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
