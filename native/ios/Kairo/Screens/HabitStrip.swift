import SwiftUI

extension HabitKind {
    /// The system symbol drawn for the habit.
    var symbol: String {
        switch self {
        case .workout: return "dumbbell"
        case .readBook: return "book"
        case .meditate: return "leaf"
        case .drinkWater: return "drop"
        case .journaling: return "square.and.pencil"
        case .earlyWake: return "sunrise"
        case .noJunkFood: return "carrot"
        }
    }
}

/// The day's habits: a tap checks one off or clears it. Context for the day's color, not a score.
struct HabitStrip: View {
    @EnvironmentObject private var timeline: Timeline
    let day: String
    @State private var choosing = false

    private let columns = [GridItem(.adaptive(minimum: 136), spacing: 8)]

    var body: some View {
        let shown = (timeline.habits[day] ?? []).filter { $0.tracked }
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Habits")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Choose") { choosing = true }
                    .font(.subheadline)
                    .accessibilityLabel("Choose which habits show")
            }
            LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
                ForEach(shown, id: \.habit) { state in
                    Button {
                        timeline.setHabit(state.habit, checked: !state.checked, on: day)
                    } label: {
                        Label(state.label, systemImage: state.habit.symbol)
                            .font(.subheadline)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                            .padding(.horizontal, 12)
                            .foregroundStyle(state.checked ? Color.white : Color.primary)
                            .background(state.checked ? Color.accentColor : Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .sensoryFeedback(.selection, trigger: state.checked)
                    .accessibilityLabel(state.label)
                    .accessibilityValue(state.checked ? "Done" : "Not done")
                    .accessibilityAddTraits(state.checked ? [.isSelected] : [])
                }
            }
        }
        .sheet(isPresented: $choosing) {
            HabitChooser(day: day)
                .presentationDetents([.medium, .large])
        }
    }
}

/// Which habits show. Hiding one keeps the days it was checked off.
private struct HabitChooser: View {
    @EnvironmentObject private var timeline: Timeline
    @Environment(\.dismiss) private var dismiss
    let day: String

    var body: some View {
        NavigationStack {
            List(timeline.habits[day] ?? [], id: \.habit) { state in
                Toggle(isOn: Binding(
                    get: { state.tracked },
                    set: { timeline.setHabit(state.habit, tracked: $0) }
                )) {
                    Label(state.label, systemImage: state.habit.symbol)
                }
            }
            .navigationTitle("Habits")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
