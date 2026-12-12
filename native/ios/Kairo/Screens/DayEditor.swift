import SwiftUI

/// One day: its grade and its note. Each change saves as it is made; there is no Save button.
struct DayEditor: View {
    @EnvironmentObject private var timeline: Timeline
    let day: String

    @State private var note = ""
    @State private var noteLoadedFor: String?
    @FocusState private var noteFocused: Bool

    private var entry: DayEntry? { timeline.entries[day] }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(alignment: .firstTextBaseline) {
                Text(DayKey.title(for: day))
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if entry != nil {
                    Menu {
                        Button("Remove this day", systemImage: "trash", role: .destructive) {
                            note = ""
                            timeline.delete(day: day)
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                    }
                    .accessibilityLabel("More for this day")
                }
            }

            HStack(spacing: 10) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    GradeButton(grade: grade, chosen: entry?.mood == grade) {
                        timeline.setMood(grade, on: day)
                    }
                }
            }

            Text(entry?.mood.meaning ?? "How was the day?")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)

            TextField("Add a short note", text: $note, axis: .vertical)
                .lineLimit(3...8)
                .textFieldStyle(.plain)
                .padding(14)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .focused($noteFocused)
                .disabled(entry == nil)
                .accessibilityLabel("Note")
                .accessibilityIdentifier("day-note")
                .accessibilityHint(entry == nil ? "Pick a mood first" : "Up to \(noteMaxChars()) characters")
                .onChange(of: note) { _, text in
                    if text.count > Int(noteMaxChars()) {
                        note = String(text.prefix(Int(noteMaxChars())))
                    }
                }
                .onChange(of: noteFocused) { _, focused in
                    if !focused { saveNote() }
                }

            ReminderList(day: day)

            HabitStrip(day: day)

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
        .onDisappear { saveNote() }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { noteFocused = false }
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
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(grade.letter)
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 48)
                .foregroundStyle(chosen ? grade.inkOnColor : Color.primary)
                .background(chosen ? grade.color : grade.color.opacity(0.18), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: chosen)
        .accessibilityLabel("Mood \(grade.letter), \(grade.meaning)")
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}
