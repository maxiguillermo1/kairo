import SwiftUI

/// One day, as an inset grouped list in the way Settings and Reminders are set: its grade and its
/// note first, then its reminders, habits, goals and photos, each a section. Each change saves as
/// it is made; there is no Save button. A host adds its own sections after the day's (`more`).
struct DayEditor<More: View>: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.moodPalette) private var palette
    @Environment(\.kairoTwo) private var two
    @Environment(\.pages) private var pages
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    /// How long a note may be, in Unicode scalars, as the core counts.
    static var noteLimit: Int { noteLengthLimit }
    let day: String
    /// Opened as a sheet: the page is thin paper over the sheet's glass, and nothing on it is glass.
    var onSheet = false
    /// Pages has no bar, so its header carries what the bar's buttons did.
    var openSettings: (() -> Void)? = nil
    var backToToday: (() -> Void)? = nil
    var close: (() -> Void)? = nil
    @ViewBuilder var more: () -> More

    @Environment(Bookmark.self) private var bookmark
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var me = UUID()
    @State private var gradeTaps = 0
    @State private var confirmingRemoval = false
    @FocusState private var noteFocused: Bool

    private var entry: DayEntry? { timeline.entries[day] }

    /// The note as typed. It is held above the layout (`Bookmark`), so a fold keeps it.
    private var note: String {
        get { bookmark.draft(day).note }
        nonmutating set { bookmark.draft(day).note = newValue }
    }

    /// The editor the person sees, when the same day is open under a sheet as well.
    private var inFront: Bool { onSheet || widthClass == .regular || timeline.pickedDay == nil }

    var body: some View {
        Group {
            if pages { pagesList } else { classicList }
        }
        .background { DayWash(mood: timeline.shownMood(on: day), onSheet: onSheet) }
        .environment(\.onGlass, onSheet)
        .scrollDismissesKeyboard(.interactively)
        // One tick for a tap on a grade, none when a day's grade only arrives from storage.
        .sensoryFeedback(.selection, trigger: gradeTaps)
        .task(id: day) {
            await timeline.load(day: day)
            let draft = bookmark.draft(day)
            let kept = timeline.entries[day]?.note ?? ""
            // Words typed and not yet saved stay: after a fold this read can be older than they are.
            if draft.stored == nil || draft.note == draft.stored { draft.note = kept }
            draft.stored = kept
            #if DEBUG
            Shown.note("day")
            #endif
        }
        .onAppear { bookmark.opened(day) }
        .onChange(of: entry?.note) { _, stored in
            bookmark.draft(day).stored = stored ?? ""
            // Take what the core kept (trimmed, cut) unless the person is typing.
            if !noteFocused, bookmark.writingDay != day { note = stored ?? "" }
        }
        .onChange(of: entry == nil) { _, gone in
            // The day's mood was removed, here or by Clear All Data: its note went with it.
            if gone { note = "" }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { saveNote() }
        }
        .onDisappear {
            saveNote()
            bookmark.closed(day, forget: day != timeline.today)
        }
        .confirmationDialog("Remove this day's mood and note?", isPresented: $confirmingRemoval, titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                note = ""
                timeline.delete(day: day)
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Its reminders, habits and photo stay.")
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { endEditing() }
            }
        }
    }

    private var classicList: some View {
        List {
            Group {
                Section {
                    moodPicker
                    noteField
                } header: {
                    dayHeader
                }

                if let before = timeline.yearsAgo[day], !before.isEmpty {
                    Section {
                        OnThisDay(entries: before)
                    } header: {
                        SectionTitle("On This Day")
                    }
                }
                ReminderList(day: day)
                HabitStrip(day: day)
                GoalList(day: day)
                DayPhoto(day: day)
                more()
            }
            .quietRows()
        }
        .compactList()
    }

    /// The day in Pages: its title, how it was, what was written, then what filled it.
    private var pagesList: some View {
        List {
            Group {
                // Under a sheet's grabber there is no clock to keep clear of, only the grabber.
                pagesHeader
                    .padding(.top, onSheet ? Space.m : 0)
                    .background(ScrollKeeper(spot: "day \(day)\(onSheet && day == timeline.today ? " sheet" : "")"))
                VStack(alignment: .leading, spacing: Space.s) {
                    HStack {
                        Text("how was it?")
                        Spacer()
                        if entry != nil {
                            Button("clear") { confirmingRemoval = true }
                                .buttonStyle(PressStyle())
                                .reach(from: 18, limit: 13)
                                .accessibilityLabel("Remove mood and note")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    moodPicker
                }
                .padding(.top, 28)
                VStack(spacing: 0) {
                    Hairline()
                    noteField.padding(.vertical, Space.s)
                    Hairline()
                }
                .padding(.top, Space.s)
                HabitStrip(day: day)
                ReminderList(day: day)
                GoalList(day: day)
                DayPhoto(day: day)
                if let before = timeline.yearsAgo[day], !before.isEmpty {
                    VStack(alignment: .leading, spacing: Space.s) {
                        Text("on this day").font(.footnote).foregroundStyle(Color.quiet)
                        OnThisDay(entries: before)
                    }
                    .padding(.top, Space.l)
                }
                more()
            }
            .pagesRow()
        }
        .modifier(PagesList())
    }

    @ViewBuilder
    private var pagesHeader: some View {
        let isToday = day == timeline.today
        let year = DayKey.year(of: day)
        PageHeader(eyebrow: isToday ? DayKey.eyebrow(for: day) : "\(DayKey.monthName(DayKey.month(of: day))) \(Int(day.suffix(2)) ?? 0)\(year == DayKey.year(of: timeline.today) ? "" : ", \(String(year))")") {
            BigTitle(text: isToday ? "today" : DayKey.weekday(for: day))
                .accessibilityAddTraits(.isHeader)
        } buttons: {
            if let backToToday { RoundButton(symbol: "arrow.uturn.backward", label: "Back to today", act: backToToday) }
            if let openSettings {
                RoundAppearance()
                RoundButton(symbol: "equal", label: "Settings", act: openSettings)
            }
            if let close { RoundButton(symbol: "checkmark", label: "Done", act: close) }
        }
    }

    /// The day's date over its first section, a dot of the day's color after it once it has one,
    /// and the day's menu at the end. The dot is the day as the year will show it.
    private var dayHeader: some View {
        let mood = timeline.shownMood(on: day)
        return HStack(spacing: Space.s) {
            // The one place the date is written, so it says the year when it is not this one.
            Text(DayKey.title(for: day, seenFrom: timeline.today).quiet(two))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color(.label))
                .accessibilityAddTraits(.isHeader)
            if let mood {
                Circle()
                    .fill(mood.bloom(in: palette))
                    .frame(width: 10, height: 10)
                    .transition(lessMotion ? .opacity : .scale.combined(with: .opacity))
                    .accessibilityHidden(true)
            }
            Spacer()
            dayMenu
        }
        .animation(Motion.unless(lessMotion, Motion.select), value: mood)
        // The menu's height with or without it, so picking a mood moves nothing below.
        .frame(minHeight: 32)
        .textCase(nil)
        .listRowInsets(EdgeInsets(top: 0, leading: Space.l, bottom: 0, trailing: Space.l))
    }

    @ViewBuilder
    private var dayMenu: some View {
        if entry != nil {
            Menu {
                Button("Remove Mood and Note", systemImage: "trash", role: .destructive) {
                    confirmingRemoval = true
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.subheadline)
                    .foregroundStyle(Color.quiet)
                    // A menu answers only where its label is, so the label is the header's height.
                    .frame(minWidth: Page.target, minHeight: 32, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("More for this day")
        }
    }

    @Environment(\.dynamicTypeSize) private var textSize

    /// The six grades: the system's segmented control, or at the accessibility text sizes six large
    /// buttons, because a segmented control's letters never grow (seen at the largest size).
    @ViewBuilder
    private var moodPicker: some View {
        if textSize.isAccessibilitySize {
            largeMoods
        } else if pages {
            MoodRow(chosen: timeline.shownMood(on: day), pick: pick)
        } else {
            moodSegments
        }
    }

    private var largeMoods: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Space.s), count: 3), spacing: Space.s) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                let chosen = timeline.shownMood(on: day) == grade
                Button { pick(grade) } label: {
                    Text(grade.letter)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(chosen ? Color(.systemBackground) : Color(.label))
                        .frame(maxWidth: .infinity, minHeight: Page.target)
                        .background(chosen ? AnyShapeStyle(.tint) : AnyShapeStyle(Color(.tertiarySystemFill)), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("\(grade.letter), \(grade.meaning)")
                .accessibilityAddTraits(chosen ? [.isSelected] : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("large-moods")
        .listRowSeparator(.hidden)
    }

    private var moodSegments: some View {
        Picker("Mood", selection: Binding(
            get: { timeline.shownMood(on: day) },
            set: { grade in if let grade { pick(grade) } }
        )) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                Text(grade.letter).tag(Optional(grade))
            }
        }
        .pickerStyle(.segmented)
        .controlSize(.small)
        .labelsHidden()
        .accessibilityIdentifier("mood")
        // The system names each segment by its letter only, so the control says what the chosen
        // letter means, and how the letters run.
        .accessibilityValue(timeline.shownMood(on: day).map { "\($0.letter), \($0.meaning)" } ?? "None")
        .accessibilityHint("A+ is the best day and F the hardest")
        // The grades and the note are one thing to fill in, so no line between them.
        .listRowSeparator(.hidden)
    }

    private var noteField: some View {
        TextField(
            "Note",
            text: Binding(get: { note }, set: { note = $0 }),
            prompt: Text((entry == nil ? "Pick a mood, then add a note" : "Add a note").quiet(pages)).foregroundStyle(Color.quiet),
            axis: .vertical
        )
        .lineLimit(1...8)
        .submitLabel(.done)
        .focused($noteFocused)
        .disabled(entry == nil)
        .accessibilityLabel("Note")
        .accessibilityIdentifier("day-note")
        .accessibilityHint(entry == nil ? "Pick a mood first" : "Up to \(DayEditor.noteLimit) characters")
        .onChange(of: note) { _, text in
            // A note is one short paragraph, and the core keeps it as one. Return ends the note
            // here, so a line break is never typed and then silently taken out.
            if text.contains(where: \.isNewline) {
                note = text.filter { !$0.isNewline }
                noteFocused = false
                return
            }
            // The core counts the same way and cuts there. Stopping here, on a whole character,
            // means it never has to cut one in half. One pass, so a long paste costs its length once.
            guard text.unicodeScalars.count > DayEditor.noteLimit else { return }
            var count = 0
            var end = text.startIndex
            for character in text {
                count += character.unicodeScalars.count
                if count > DayEditor.noteLimit { break }
                end = text.index(after: end)
            }
            note = String(text[..<end])
        }
        .onChange(of: noteFocused) { _, focused in
            bookmark.keyboard(focused, day: day, field: .note, by: me)
            if !focused { saveNote() }
        }
        .task(id: bookmark.resuming) {
            // Off for a day with no mood, and until this layout has read the day.
            guard inFront, entry != nil else { return }
            await bookmark.resume(day, .note) { noteFocused = true }
        }
        .wholeRow { if entry != nil { noteFocused = true } }
        // Saved a moment after the typing stops, so closing the app mid-note loses nothing.
        .task(id: note) {
            try? await Task.sleep(for: .milliseconds(800))
            if !Task.isCancelled { saveNote() }
        }
    }

    private func pick(_ grade: MoodGrade) {
        gradeTaps += 1
        timeline.setMood(grade, on: day)
    }

    private func saveNote() {
        guard bookmark.draft(day).stored != nil, let entry, entry.note != note else { return }
        timeline.setNote(note, on: day)
    }
}


/// On this day: the same date in each earlier year with a mood, nearest first, as a row of the
/// grades' blooms with their years under them. Only colors and years show here; a day's note
/// waits behind a tap, so looking back is something the person chooses.
private struct OnThisDay: View {
    @Environment(Timeline.self) private var timeline
    let entries: [DayEntry]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(entries, id: \.day) { entry in
                        Button { timeline.pickedDay = entry.day } label: {
                            VStack(spacing: 3) {
                                MoodBadge(mood: entry.mood, holds: timeline.holds(on: entry.day))
                                Text(String(DayKey.year(of: entry.day)))
                                    .font(.caption2.weight(.medium))
                                    .monospacedDigit()
                                    .foregroundStyle(Color.quiet)
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle())
                        .accessibilityLabel("\(DayKey.title(for: entry.day)), \(String(DayKey.year(of: entry.day))), mood \(entry.mood.letter)")
                        .accessibilityHint("Opens that day")
                    }
                }
            }
            .scrollClipDisabled()
    }
}

extension DayEditor where More == EmptyView {
    init(day: String, onSheet: Bool = false, openSettings: (() -> Void)? = nil, backToToday: (() -> Void)? = nil, close: (() -> Void)? = nil) {
        self.init(day: day, onSheet: onSheet, openSettings: openSettings, backToToday: backToToday, close: close) { EmptyView() }
    }
}

/// How long a note may be, in Unicode scalars, asked of the core once. (A generic type can't hold
/// a static stored property.)
private let noteLengthLimit = Int(noteMaxChars())
