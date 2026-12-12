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
    @Environment(\.dynamicTypeSize) private var textSize
    let day: String
    @State private var choosing = false
    @State private var taps = 0

    /// Two or more across, or one to a line when the names are set very large.
    private var columns: [GridItem] {
        textSize.isAccessibilitySize ? [GridItem(.flexible())] : [GridItem(.adaptive(minimum: 136), spacing: 8)]
    }

    var body: some View {
        let shown = (timeline.habits[day] ?? []).filter { $0.tracked }
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Habits")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Choose") { choosing = true }
                    .font(.subheadline)
                    .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Choose which habits show")
            }
            LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
                ForEach(shown, id: \.habit) { state in
                    Button {
                        taps += 1
                        timeline.setHabit(state.habit, checked: !state.checked, on: day)
                    } label: {
                        // Done is a filled chip and a checkmark: told by shape as well as by tone.
                        Label(state.label, systemImage: state.checked ? "checkmark" : state.habit.symbol)
                            .font(.subheadline.weight(state.checked ? .semibold : .regular))
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .padding(.horizontal, 12)
                            .foregroundStyle(state.checked ? Color(.systemBackground) : Color.primary)
                            .background(state.checked ? Color.primary : Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(state.label)
                    .accessibilityValue(state.checked ? "Done" : "Not done")
                    .accessibilityAddTraits(state.checked ? [.isSelected] : [])
                }
            }
            // One tick for a tap, none when a day's habits only arrive from storage.
            .sensoryFeedback(.selection, trigger: taps)
        }
        .sheet(isPresented: $choosing) {
            HabitChooser(day: day)
                .presentationDetents([.medium, .large])
                .showsProblems()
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
