import SwiftUI

/// The day's goals: show up on enough days. A tap marks the day shown up for, or not; the ring
/// fills toward the goal's length. Hold a goal to remove it. The core keeps the days and works
/// out the streak and the ring.
struct GoalList: View {
    @Environment(Timeline.self) private var timeline
    let day: String
    @State private var draft = ""
    @State private var taps = 0

    private var goals: [DayGoal] { timeline.goals[day] ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !goals.isEmpty { SectionLabel("Goals") }
            ForEach(goals, id: \.id) { goal in
                Button {
                    taps += 1
                    timeline.setGoal(goal.id, done: !goal.done, on: day)
                } label: {
                    HStack(alignment: .center, spacing: 12) {
                        GoalRing(percent: goal.percent, done: goal.done, completed: goal.completed)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(goal.title)
                                .foregroundStyle(.primary)
                                .lineLimit(2)
                            Text(standing(goal))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: Page.row)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(goal.completed)
                .accessibilityLabel(goal.title)
                .accessibilityValue("\(goal.done ? "Done today" : "Not done today"), \(standing(goal))")
                .accessibilityAddTraits(goal.done ? [.isSelected] : [])
                .contextMenu {
                    Button("Remove Goal", systemImage: "trash", role: .destructive) {
                        timeline.removeGoal(goal.id, on: day)
                    }
                }
                .accessibilityAction(named: "Remove Goal") { timeline.removeGoal(goal.id, on: day) }
            }
            HStack(spacing: 12) {
                AddMark()
                TextField("Goal", text: $draft, prompt: Text("Add a goal, 30 days").foregroundStyle(.secondary))
                    .textFieldStyle(.plain)
                    .submitLabel(.done)
                    .frame(maxWidth: .infinity, minHeight: Page.row, alignment: .leading)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Add a goal")
                    .accessibilityIdentifier("new-goal")
                    .onSubmit { add() }
            }
            .padding(.horizontal, 12)
            .glass(in: Capsule(), interactive: false)
            .padding(.top, 2)
        }
        .sensoryFeedback(.selection, trigger: taps)
    }

    /// "Day 3 of 30 · 2 in a row", or "Done, 30 of 30".
    private func standing(_ goal: DayGoal) -> String {
        if goal.completed {
            return "Done, \(goal.loggedDays) of \(goal.lengthDays)"
        }
        let streak = goal.streak > 1 ? " · \(goal.streak) in a row" : ""
        return "\(goal.loggedDays) of \(goal.lengthDays) days\(streak)"
    }

    private func add() {
        let title = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else {
            draft = ""
            return
        }
        Task {
            if await timeline.addGoal(title, on: day) { draft = "" }
        }
    }
}

/// A ring that fills toward the goal's length, with a check inside on a day shown up for.
private struct GoalRing: View {
    let percent: Double
    let done: Bool
    let completed: Bool
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 22
    @Environment(\.accessibilityReduceMotion) private var lessMotion

    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.12), lineWidth: 2.5)
            Circle()
                .trim(from: 0, to: min(1, max(0, percent / 100)))
                .stroke(Color.primary, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            if done || completed {
                Image(systemName: "checkmark")
                    .font(.system(size: size * 0.42, weight: .bold))
                    .foregroundStyle(.primary)
            }
        }
        .frame(width: size, height: size)
        .animation(lessMotion ? nil : .snappy(duration: 0.3), value: percent)
        .accessibilityHidden(true)
    }
}
