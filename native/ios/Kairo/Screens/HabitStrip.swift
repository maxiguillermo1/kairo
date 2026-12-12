import SwiftUI

/// The day's habits: a tap checks one off or clears it. Context for the day's color, not a score.
struct HabitStrip: View {
    @EnvironmentObject private var timeline: Timeline
    @Environment(\.dynamicTypeSize) private var textSize
    let day: String
    @State private var choosing = false
    @State private var taps = 0

    /// Two or more across, or one to a line when the names are set very large.
    private var columns: [GridItem] {
        textSize.isAccessibilitySize ? [GridItem(.flexible())] : [GridItem(.adaptive(minimum: 150), spacing: 12)]
    }

    var body: some View {
        let shown = (timeline.habits[day] ?? []).filter { $0.tracked }
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionLabel("Habits")
                Spacer()
                Button("Choose") { choosing = true }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Choose which habits show")
            }
            LazyVGrid(columns: columns, alignment: .leading, spacing: 0) {
                ForEach(shown, id: \.habit) { state in
                    Button {
                        taps += 1
                        timeline.setHabit(state.habit, checked: !state.checked, on: day)
                    } label: {
                        // A habit is its name and the same ring a reminder has. No picture, no box.
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            DoneMark(done: state.checked)
                            Text(state.label)
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(.leading)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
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
            // A list to pick from, with the same ring as everywhere else: filled means it shows.
            List(timeline.habits[day] ?? [], id: \.habit) { state in
                Button {
                    timeline.setHabit(state.habit, tracked: !state.tracked)
                } label: {
                    HStack(spacing: 12) {
                        DoneMark(done: state.tracked)
                        Text(state.label)
                            .foregroundStyle(.primary)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel(state.label)
                .accessibilityValue(state.tracked ? "Shown" : "Hidden")
                .accessibilityAddTraits(state.tracked ? [.isSelected] : [])
            }
            .listStyle(.plain)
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
