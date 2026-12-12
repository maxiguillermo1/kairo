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
            HStack(alignment: .center) {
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
                        Image(systemName: "ellipsis")
                            .font(.body.weight(.medium))
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("More for this day")
                }
            }
            // As tall with the menu as without, so picking a mood does not push the page down.
            .frame(minHeight: 44)

            LazyVGrid(columns: gradeColumns, spacing: 10) {
                ForEach(MoodGrade.all, id: \.self) { grade in
                    GradeButton(grade: grade, chosen: entry?.mood == grade, dimmed: entry != nil && entry?.mood != grade) {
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
            .lineLimit(1...8)
            .textFieldStyle(.plain)
            .submitLabel(.done)
            // No box: the note is words on the page. The whole line is the place to tap.
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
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

            Divider()
            ReminderList(day: day)
            Divider()
            HabitStrip(day: day)
            Divider()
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
    /// Another grade is the day's: this one steps back.
    let dimmed: Bool
    let action: () -> Void

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
    }

    var body: some View {
        Button(action: action) {
            Text(grade.letter)
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 48)
                // A day with no mood shows all six at full strength, as the year map would paint
                // them. Once one is picked the other five fade and keep the text color.
                .foregroundStyle(dimmed ? Color.primary : grade.inkOnColor)
                .background(grade.color.opacity(dimmed ? DayPaint.fadedGradeOpacity : 1), in: shape)
                // The chosen grade is also ringed, a little way out, so it is told apart by more
                // than how strong its color is.
                .padding(4)
                .overlay {
                    if chosen {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(Color.primary, lineWidth: 1.5)
                    }
                }
                .padding(-4)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("Mood \(grade.letter), \(grade.meaning)")
        .accessibilityInputLabels([grade.letter, grade.meaning])
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}
