import SwiftUI

/// The day's reminders: things to remember, in the order they were written. A tap marks one done.
struct ReminderList: View {
    @EnvironmentObject private var timeline: Timeline
    let day: String
    @State private var draft = ""
    /// The reminder whose time of day is being set.
    @State private var timing: DayReminder?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Reminders")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)

            ForEach(timeline.reminders[day] ?? [], id: \.id) { reminder in
                Button {
                    timeline.setReminder(reminder.id, done: !reminder.done, on: day)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: reminder.done ? "checkmark.circle.fill" : "circle")
                            .font(.title3)
                            .foregroundStyle(reminder.done ? Color.accentColor : Color.secondary)
                        Text(reminder.title)
                            .strikethrough(reminder.done)
                            .foregroundStyle(reminder.done ? Color.secondary : Color.primary)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        if let minutes = reminder.remindMinutes {
                            Text(ReminderTime.label(minutes: minutes))
                                .font(.subheadline)
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(minHeight: 36)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: reminder.done)
                .accessibilityLabel(reminder.title)
                .accessibilityValue(spoken(reminder))
                .accessibilityAction(named: "Set a Time") { timing = reminder }
                .accessibilityAction(named: "Delete") {
                    timeline.deleteReminder(reminder.id, on: day)
                }
                .contextMenu {
                    Button("Set a Time", systemImage: "clock") { timing = reminder }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        timeline.deleteReminder(reminder.id, on: day)
                    }
                }
            }

            TextField("Add a reminder", text: $draft)
                .textFieldStyle(.plain)
                .submitLabel(.done)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityIdentifier("new-reminder")
                .onSubmit {
                    let title = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                    draft = ""
                    if !title.isEmpty {
                        timeline.addReminder(title, on: day)
                    }
                }
        }
        .sheet(item: $timing) { reminder in
            ReminderTimeSheet(reminder: reminder) { minutes in
                timeline.setReminder(reminder.id, time: minutes, on: day)
            }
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
            VStack(spacing: 16) {
                DatePicker("Time of day", selection: $time, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.wheel)
                    .labelsHidden()
                Text("Kairo shows this time beside the reminder. It does not send a notification.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                if reminder.remindMinutes != nil {
                    Button("Remove Time", role: .destructive) {
                        save(nil)
                        dismiss()
                    }
                }
                Spacer(minLength: 0)
            }
            .padding()
            .navigationTitle(reminder.title)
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
        .presentationDetents([.medium])
    }
}
