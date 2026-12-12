import SwiftUI

/// The day's reminders: things to remember, in the order they were written. A tap marks one done.
struct ReminderList: View {
    @EnvironmentObject private var timeline: Timeline
    let day: String
    @State private var draft = ""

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
                    }
                    .frame(minHeight: 36)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: reminder.done)
                .contextMenu {
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        timeline.deleteReminder(reminder.id, on: day)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(reminder.title)
                .accessibilityValue(reminder.done ? "Done" : "Not done")
                .accessibilityAction(named: "Delete") {
                    timeline.deleteReminder(reminder.id, on: day)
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
    }
}
