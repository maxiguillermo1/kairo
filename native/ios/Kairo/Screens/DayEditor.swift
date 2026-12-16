import SwiftUI

/// One day: its grade and its note. Each change saves as it is made; there is no Save button.
struct DayEditor: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let day: String

    @State private var note = ""
    @State private var noteLoadedFor: String?
    @State private var gradeTaps = 0
    @State private var confirmingRemoval = false
    @FocusState private var noteFocused: Bool
    /// The picked grade's bloom is one shape that moves from letter to letter.
    @Namespace private var moodBar
    @ScaledMetric(relativeTo: .subheadline) private var orb: CGFloat = 38

    private var entry: DayEntry? { timeline.entries[day] }

    /// Six across, or three and three when the letters are set very large and "A+" would not fit.
    private var gradeColumns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 2), count: textSize.isAccessibilitySize ? 3 : 6)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .center) {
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
                    prompt: Text(entry == nil ? "Pick a mood, then add a note" : "Add a short note").foregroundStyle(.secondary),
                    axis: .vertical
                )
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
            .lookSection()

            if let before = timeline.yearsAgo[day], !before.isEmpty {
                OnThisDay(entries: before)
            }
            ReminderList(day: day)
                .padding(.top, 4)
                .lookSection()
            HabitStrip(day: day)
                .lookSection()
            GoalList(day: day)
                .lookSection()
            DayPhoto(day: day)
                .lookSection()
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

    /// The six grades, as each look draws them. Every one reads the same to VoiceOver.
    @ViewBuilder
    private var moodPicker: some View {
        let shown = timeline.shownMood(on: day)
        switch Look.now {
        case .current:
            // Six letters on one glass bar. The picked one is lit with its bloom, and the bloom
            // slides from the old grade to the new one, so the eye follows the change.
            LazyVGrid(columns: gradeColumns, spacing: 2) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    GradeButton(grade: grade, chosen: shown == grade, bar: moodBar) { pick(grade) }
                }
            }
            .padding(3)
            .glass(in: RoundedRectangle(cornerRadius: textSize.isAccessibilitySize ? 18 : 19, style: .continuous), interactive: false)
        case .native:
            // Calendar's day circles: a quiet fill until picked, then the grade's bloom.
            LazyVGrid(columns: gradeColumns, spacing: 8) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    let chosen = shown == grade
                    Button { pick(grade) } label: {
                        Text(grade.letter)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(chosen ? grade.inkOnBloom : Color.primary)
                            .frame(width: orb, height: orb)
                            .background {
                                Circle().fill(chosen ? AnyShapeStyle(grade.bloom) : AnyShapeStyle(Color(.tertiarySystemFill)))
                            }
                            .frame(maxWidth: .infinity, minHeight: Page.target)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .gradeSpoken(grade, chosen: chosen)
                }
            }
        case .glass:
            // Six drops of glass that blend where they meet; the picked one takes its grade's color.
            GlassGroup(spacing: 6) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: gradeColumns.count), spacing: 6) {
                    ForEach(MoodGrade.all, id: \.self) { grade in
                        let chosen = shown == grade
                        Button { pick(grade) } label: {
                            Text(grade.letter)
                                .font(.headline)
                                .foregroundStyle(Color.primary)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .glass(in: Capsule(), tint: chosen ? grade.color.opacity(0.7) : nil)
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .gradeSpoken(grade, chosen: chosen)
                    }
                }
            }
        case .signature:
            // The six blooms always in view, the year's palette; the picked one comes forward.
            LazyVGrid(columns: gradeColumns, spacing: 8) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    let chosen = shown == grade
                    Button { pick(grade) } label: {
                        Text(grade.letter)
                            .font(.system(.footnote, design: .rounded).weight(.bold))
                            .foregroundStyle(grade.inkOnBloom)
                            .frame(width: orb, height: orb)
                            .background(grade.bloom, in: Circle())
                            .opacity(chosen || shown == nil ? 1 : 0.5)
                            .overlay {
                                if chosen {
                                    Circle().strokeBorder(Color.primary, lineWidth: 1.5).padding(-5)
                                }
                            }
                            .scaleEffect(chosen ? 1.12 : 1)
                            .frame(maxWidth: .infinity, minHeight: 52)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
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

private struct GradeButton: View {
    let grade: MoodGrade
    let chosen: Bool
    let bar: Namespace.ID
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(grade.letter)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(chosen ? grade.inkOnBloom : Color.primary.opacity(0.7))
                .frame(maxWidth: .infinity, minHeight: Page.control)
                .background {
                    if chosen {
                        Capsule()
                            .fill(grade.bloom)
                            .matchedGeometryEffect(id: "picked", in: bar)
                    }
                }
                // 44 points for a finger: the bar's height and 3 points past it.
                .reach(from: Page.control)
        }
        .buttonStyle(PressStyle())
        .gradeSpoken(grade, chosen: chosen)
    }
}

extension View {
    /// A grade button as VoiceOver and Voice Control know it, the same in every look.
    func gradeSpoken(_ grade: MoodGrade, chosen: Bool) -> some View {
        accessibilityLabel("Mood \(grade.letter), \(grade.meaning)")
            .accessibilityInputLabels([grade.letter, grade.meaning])
            .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}

/// The day's date as each look sets it. One header to VoiceOver.
private struct DayHeading: View {
    let day: String

    var body: some View {
        let title = DayKey.title(for: day)
        let parts = title.split(separator: ",", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
        let weekday = parts.first ?? title
        let date = parts.count > 1 ? parts[1] : ""
        Group {
            switch Look.now {
            case .current:
                Text(title).font(.title3.weight(.semibold))
            case .glass:
                Text(title).font(.system(.title3, design: .rounded).weight(.semibold))
            case .native:
                // Calendar's way: the weekday small and red, the date large.
                VStack(alignment: .leading, spacing: 0) {
                    Text(weekday.uppercased())
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.red)
                    Text(date.isEmpty ? title : date)
                        .font(.title2.weight(.bold))
                }
            case .signature:
                VStack(alignment: .leading, spacing: 0) {
                    Text(date.isEmpty ? title : date)
                        .font(Look.now.title(.title2, weight: .semibold))
                    Text(weekday)
                        .font(.system(.subheadline, design: .serif).italic())
                        .foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Where the note is written, in each look.
private struct NoteSurface: ViewModifier {
    /// The day's mood color, for the signature look's rule.
    let accent: Color?

    func body(content: Content) -> some View {
        switch Look.now {
        case .current:
            // The note is content, so it is no glass: the first Kairo's soft well with a hairline
            // edge. The whole of it is the place to tap.
            content
                .padding(Space.m)
                .frame(maxWidth: .infinity, minHeight: 72, alignment: .topLeading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: Radius.field, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: Radius.field, style: .continuous)
                        .strokeBorder(Color(.separator), lineWidth: 0.5)
                }
        case .native:
            // The section is the surface; the note is its words.
            content
                .padding(.vertical, Space.xs)
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
        case .glass:
            content
                .padding(Space.l)
                .frame(maxWidth: .infinity, minHeight: 80, alignment: .topLeading)
                .glass(in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous), interactive: false)
        case .signature:
            // Written on the page, beside a line in the day's own color.
            content
                .font(.system(.body, design: .serif))
                .padding(.leading, Space.m)
                .padding(.vertical, Space.xs)
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
                .overlay(alignment: .leading) {
                    Capsule().fill(accent ?? Color.primary.opacity(0.15)).frame(width: 3)
                }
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
