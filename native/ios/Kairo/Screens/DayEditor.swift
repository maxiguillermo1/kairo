import SwiftUI

/// One day: its grade and its note. Each change saves as it is made; there is no Save button.
struct DayEditor: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @Environment(\.colorScheme) private var scheme
    @Namespace private var pickedMood
    let day: String

    @State private var note = ""
    @State private var noteLoadedFor: String?
    @State private var gradeTaps = 0
    @State private var confirmingRemoval = false
    @FocusState private var noteFocused: Bool

    private var entry: DayEntry? { timeline.entries[day] }

    /// Six across, or three and three when the letters are set very large and "A+" would not fit.
    private var gradeColumns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 6), count: textSize.isAccessibilitySize ? 3 : 6)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            // The menu stays by the date's first line when large text wraps it.
            HStack(alignment: .firstTextBaseline) {
                DayHeading(day: day)
                Spacer()
                if entry != nil {
                    Menu {
                        Button("Remove Mood and Note", systemImage: "trash", role: .destructive) {
                            confirmingRemoval = true
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.body.weight(.medium))
                            .foregroundStyle(.secondary)
                            .frame(minWidth: Page.target, minHeight: Page.control, alignment: .trailing)
                            .reach(from: Page.control)
                    }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .accessibilityLabel("More for this day")
                }
            }
            // As tall with the menu as without, so picking a mood does not push the page down.
            .frame(minHeight: Page.control)

            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    SectionLabel("Mood")
                    moodPicker
                        .animation(Motion.unless(lessMotion, Motion.select), value: timeline.shownMood(on: day))
                        // One tick for the tap. Not one for each button whose look changed, and none
                        // when a day's grade only arrives from storage.
                        .sensoryFeedback(.selection, trigger: gradeTaps)
                }

                SectionLabel("Note")
                    .padding(.bottom, -10)
                TextField(
                    "Note",
                    text: $note,
                    prompt: Text(""),
                    axis: .vertical
                )
                .hint(entry == nil ? "Pick a mood, then add a note" : "Add a short note", shown: note.isEmpty, alignment: .topLeading)
                .lineLimit(2...8)
                .textFieldStyle(.plain)
                .submitLabel(.done)
                .modifier(NoteSurface(accent: timeline.shownMood(on: day)?.color))
                .contentShape(Rectangle())
                .onTapGesture { noteFocused = true }
                .focused($noteFocused)
                .disabled(entry == nil)
                .accessibilityLabel("Note")
                .accessibilityIdentifier("day-note")
                .accessibilityHint(entry == nil ? "Pick a mood first" : "Up to \(noteMaxChars()) characters")
                .onChange(of: note) { _, text in
                    // A note is one short paragraph, and the core keeps it as one. Return ends the note
                    // here, so a line break is never typed and then silently taken out.
                    if text.contains(where: \.isNewline) {
                        note = text.filter { !$0.isNewline }
                        noteFocused = false
                        return
                    }
                    // The core counts the same way and cuts there. Stopping here, on a whole character,
                    // means it never has to cut one in half.
                    var kept = text
                    while kept.unicodeScalars.count > Int(noteMaxChars()) {
                        kept.removeLast()
                    }
                    if kept != text { note = kept }
                }
                .onChange(of: noteFocused) { _, focused in
                    if !focused { saveNote() }
                }
                // Saved a moment after the typing stops, so closing the app mid-note loses nothing.
                .task(id: note) {
                    try? await Task.sleep(for: .milliseconds(800))
                    if !Task.isCancelled { saveNote() }
                }
            }

            if let before = timeline.yearsAgo[day], !before.isEmpty {
                OnThisDay(entries: before)
            }
            ReminderList(day: day)
                .padding(.top, 4)
            HabitStrip(day: day)
            GoalList(day: day)
            DayPhoto(day: day)
        }
        .task(id: day) {
            await timeline.load(day: day)
            note = timeline.entries[day]?.note ?? ""
            noteLoadedFor = day
        }
        .onChange(of: entry?.note) { _, stored in
            // Take what the core kept (trimmed, cut) unless the person is typing.
            if !noteFocused { note = stored ?? "" }
        }
        .onChange(of: entry == nil) { _, gone in
            // The day's mood was removed, here or by Clear All Data: its note went with it.
            if gone { note = "" }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { saveNote() }
        }
        .onDisappear { saveNote() }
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

    private func pick(_ grade: MoodGrade) {
        gradeTaps += 1
        timeline.setMood(grade, on: day)
    }

    /// The six grades as drops of Liquid Glass that blend where they meet, each faintly its
    /// grade's color, so the palette is always in view. The picked one fills with its color. The
    /// letters never fade: dimming is in the glass only.
    @ViewBuilder
    private var moodPicker: some View {
        if Swatch.now.plainer {
            unifiedPicker
        } else {
            dropsPicker
        }
    }

    /// The color study's selector: one neutral glass bar; the picked grade's solid color is one
    /// shape that slides from letter to letter. Unpicked letters are plain.
    private var unifiedPicker: some View {
        let shown = timeline.shownMood(on: day)
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: gradeColumns.count), spacing: 2) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                let chosen = shown == grade
                Button { pick(grade) } label: {
                    Text(grade.letter)
                        .font(.headline)
                        .foregroundStyle(chosen ? grade.inkOnBloom : Color.primary)
                        .frame(maxWidth: .infinity, minHeight: Page.target)
                        .background {
                            if chosen {
                                Capsule().fill(grade.color).matchedGeometryEffect(id: "picked", in: pickedMood)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .gradeSpoken(grade, chosen: chosen)
            }
        }
        .padding(3)
        .glass(in: Capsule(), interactive: false)
    }

    private var dropsPicker: some View {
        let shown = timeline.shownMood(on: day)
        return GlassGroup(spacing: 6) {
            LazyVGrid(columns: gradeColumns, spacing: 6) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    let chosen = shown == grade
                    Button { pick(grade) } label: {
                        Text(grade.letter)
                            .font(.headline)
                            .foregroundStyle(Color.primary)
                            .frame(maxWidth: .infinity, minHeight: Page.target + 4)
                            // Fainter on black, where a low tint of a dark color turns muddy.
                            .glass(in: Capsule(), tint: grade.color.opacity(chosen ? 0.75 : (scheme == .dark ? 0.09 : 0.14)))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .gradeSpoken(grade, chosen: chosen)
                }
            }
        }
    }

    private func saveNote() {
        guard noteLoadedFor == day, let entry, entry.note != note else { return }
        timeline.setNote(note, on: day)
    }
}

extension View {
    /// A grade button as VoiceOver and Voice Control know it.
    func gradeSpoken(_ grade: MoodGrade, chosen: Bool) -> some View {
        accessibilityLabel("Mood \(grade.letter), \(grade.meaning)")
            .accessibilityInputLabels([grade.letter, grade.meaning])
            .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}

/// The day's date: one header to VoiceOver.
private struct DayHeading: View {
    let day: String

    var body: some View {
        let title = DayKey.title(for: day)
        let parts = title.split(separator: ",", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        let weekday = parts.first ?? title
        let date = parts.count > 1 ? parts[1] : ""
        // The date in the serif, the weekday under it in italic, as a page of a journal is headed.
        VStack(alignment: .leading, spacing: 0) {
            Text(date.isEmpty ? title : date)
                .font(Typeface.title(.title2))
            if !date.isEmpty {
                Text(weekday)
                    .font(.system(.subheadline, design: .serif).italic())
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Where the note is written.
private struct NoteSurface: ViewModifier {
    /// The day's mood color, for the line beside the note.
    let accent: Color?

    func body(content: Content) -> some View {
        // Written on the page, beside a line in the day's own color: no box, no glass.
        content
            .font(Typeface.words)
            .padding(.leading, Space.m)
            .padding(.vertical, Space.xs)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
            .overlay(alignment: .leading) {
                Capsule().fill(accent ?? Color.primary.opacity(0.15)).frame(width: 3)
            }
    }
}

/// On this day: the same date in each earlier year with a mood, nearest first, as a row of the
/// grades' blooms with their years under them. Only colors and years show here; a day's note
/// waits behind a tap, so looking back is something the person chooses.
private struct OnThisDay: View {
    @Environment(Timeline.self) private var timeline
    @ScaledMetric(relativeTo: .caption) private var dot: CGFloat = 30
    let entries: [DayEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel("On this day")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(entries, id: \.day) { entry in
                        Button { timeline.pickedDay = entry.day } label: {
                            VStack(spacing: 5) {
                                Text(entry.mood.letter)
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(entry.mood.inkOnBloom)
                                    .frame(width: dot, height: dot)
                                    .background(entry.mood.bloom, in: Circle())
                                Text(String(DayKey.year(of: entry.day)))
                                    .font(.caption2.weight(.medium))
                                    .monospacedDigit()
                                    .foregroundStyle(.secondary)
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
}
