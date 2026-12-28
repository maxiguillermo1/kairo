import SwiftUI

/// The day's reminders, as a section in the way Reminders lists them: a circle to tap done, a
/// New Reminder row at the end, a swipe to delete or set a time.
struct ReminderList: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.pages) private var pages
    let day: String
    @State private var doneTaps = 0
    /// The reminder whose time of day is being set.
    @State private var timing: DayReminder?

    var body: some View {
        Section {
            ForEach(timeline.reminders[day] ?? [], id: \.id) { reminder in
                Button {
                    doneTaps += 1
                    timeline.setReminder(reminder.id, done: !reminder.done, on: day)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        DoneMark(done: reminder.done)
                        // At very large text the time goes under the words, so both can be read.
                        if textSize.isAccessibilitySize {
                            VStack(alignment: .leading, spacing: 2) {
                                words(reminder)
                                time(reminder)
                            }
                            Spacer(minLength: 0)
                        } else {
                            words(reminder)
                            Spacer(minLength: 0)
                            time(reminder)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(reminder.title)
                .accessibilityValue(spoken(reminder))
                .accessibilityAction(named: "Set a Time") { timing = reminder }
                .accessibilityAction(named: "Delete") {
                    timeline.deleteReminder(reminder.id, on: day)
                }
                .swipeActions {
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        timeline.deleteReminder(reminder.id, on: day)
                    }
                    Button("Time", systemImage: "clock") { timing = reminder }
                }
                .contextMenu {
                    Button("Set a Time", systemImage: "clock") { timing = reminder }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        timeline.deleteReminder(reminder.id, on: day)
                    }
                }
            }

            // Reminders' own "New Reminder" row: the mark and the words in the app's tint.
            AddField(prompt: "New Reminder", name: "Add a reminder", identifier: "new-reminder", day: day, field: .reminder) { title in
                await timeline.addReminder(title, on: day)
            }
            // On this one row, not the section: a section's modifiers land on every row in it.
            // One tick for a tap, none when a day's reminders only arrive from storage.
            .sensoryFeedback(.selection, trigger: doneTaps)
            .sheet(item: $timing) { reminder in
                ReminderTimeSheet(reminder: reminder) { minutes in
                    timeline.setReminder(reminder.id, time: minutes, on: day)
                }
                .showsProblems()
            }
        } header: {
            if !pages { SectionTitle("Reminders") }
        }
    }

    private func words(_ reminder: DayReminder) -> some View {
        Text(reminder.title)
            .strikethrough(reminder.done)
            .foregroundStyle(reminder.done ? Color.quiet : Color.primary)
            .multilineTextAlignment(.leading)
    }

    @ViewBuilder
    private func time(_ reminder: DayReminder) -> some View {
        if let minutes = reminder.remindMinutes {
            Text(ReminderTime.label(minutes: minutes))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Color.quiet)
        }
    }

    /// What VoiceOver says after the reminder's words: done or not, then its time of day if it has one.
    private func spoken(_ reminder: DayReminder) -> String {
        let done = reminder.done ? "Done" : "Not done"
        guard let minutes = reminder.remindMinutes else { return done }
        return "\(done), \(ReminderTime.label(minutes: minutes))"
    }
}

/// Picks a reminder's time of day, or takes it away.
private struct ReminderTimeSheet: View {
    let reminder: DayReminder
    let save: (UInt16?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var time: Date

    init(reminder: DayReminder, save: @escaping (UInt16?) -> Void) {
        self.reminder = reminder
        self.save = save
        // Nine in the morning until the person picks.
        _time = State(initialValue: ReminderTime.date(minutes: reminder.remindMinutes ?? 9 * 60))
    }

    var body: some View {
        NavigationStack {
            // It scrolls, so at large text the sentence and Remove Time can still be reached.
            ScrollView {
            VStack(spacing: 16) {
                // Its words in full. As the bar's title a long one was cut short, and the check for
                // cut text passed it over as the bar's own.
                Text(reminder.title)
                    .font(.headline)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                DatePicker("Time of day", selection: $time, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.wheel)
                    .labelsHidden()
                Text("Kairo shows this time beside the reminder. It does not send a notification.")
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                    .multilineTextAlignment(.center)
                if reminder.remindMinutes != nil {
                    Button(role: .destructive) {
                        save(nil)
                        dismiss()
                    } label: {
                        Text("Remove Time")
                            .foregroundStyle(Color.alarm)
                            .frame(minWidth: Page.target, minHeight: Page.target)
                            .contentShape(Rectangle())
                    }
                }
            }
            .padding()
            }
            .background { SheetPaper() }
            .navigationTitle("Time")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        save(ReminderTime.minutes(of: time))
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
