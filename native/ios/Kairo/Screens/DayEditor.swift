import SwiftUI

/// One day: its grade and its note. Each change saves as it is made; there is no Save button.
struct DayEditor: View {
    @EnvironmentObject private var timeline: Timeline
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var textSize
    let day: String

    @State private var note = ""
    @State private var noteLoadedFor: String?
    @State private var gradeTaps = 0
    @State private var confirmingRemoval = false
    @FocusState private var noteFocused: Bool

    private var entry: DayEntry? { timeline.entries[day] }

    /// Six across, or three and three when the letters are set very large and "A+" would not fit.
    private var gradeColumns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 10), count: textSize.isAccessibilitySize ? 3 : 6)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(alignment: .firstTextBaseline) {
                Text(DayKey.title(for: day))
                    .font(.title2.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if entry != nil {
                    Menu {
                        Button("Remove Mood and Note", systemImage: "trash", role: .destructive) {
                            confirmingRemoval = true
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("More for this day")
                }
            }

            LazyVGrid(columns: gradeColumns, spacing: 10) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    GradeButton(grade: grade, chosen: entry?.mood == grade) {
                        gradeTaps += 1
                        timeline.setMood(grade, on: day)
                    }
                }
            }
            // One tick for the tap. Not one for each button whose look changed, and none when a
            // day's grade only arrives from storage.
            .sensoryFeedback(.selection, trigger: gradeTaps)

            Text(entry?.mood.meaning ?? "How was the day?")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)

            TextField(
                "Note",
                text: $note,
                prompt: Text(entry == nil ? "Pick a mood, then add a note" : "Add a short note").foregroundStyle(.secondary),
                axis: .vertical
            )
            .lineLimit(3...8)
            .textFieldStyle(.plain)
            .submitLabel(.done)
            .padding(14)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
                // The chosen grade is ringed as the chosen day is on the year map, so it is told
                // apart by more than how strong its color is.
                .overlay {
                    if chosen {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(Color.primary, lineWidth: 2)
                    }
                }
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("Mood \(grade.letter), \(grade.meaning)")
        .accessibilityInputLabels([grade.letter, grade.meaning])
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}
