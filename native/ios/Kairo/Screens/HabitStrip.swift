import SwiftUI

/// Each habit's outline symbol and its pastel, from the first Kairo's catalog
/// (`src/lib/constants/habitsCatalog.js`: `activeBg`, `activeFg`, `catalogSurfaceDark`).
extension HabitKind {
    var symbol: String {
        switch self {
        case .workout: return "dumbbell"
        case .readBook: return "book"
        case .meditate: return "leaf"
        case .drinkWater: return "drop"
        case .journaling: return "square.and.pencil"
        case .earlyWake: return "sun.max"
        case .noJunkFood: return "carrot"
        }
    }

    /// (fill when done in light, its text in light, fill when done in dark as RGB and opacity)
    private var pastel: (light: UInt32, ink: UInt32, dark: UInt32, darkOpacity: Double) {
        switch self {
        case .workout: return (0xFFD6E5, 0x4A1530, 0xFFAAC8, 0.2)
        case .readBook: return (0xD6E8FF, 0x162C4A, 0x78B4FF, 0.2)
        case .meditate: return (0xE8E0FF, 0x2D214A, 0xBEAAFF, 0.22)
        case .drinkWater: return (0xD6F7FF, 0x143E4A, 0x64D2F0, 0.18)
        case .journaling: return (0xFFF2D6, 0x4A3814, 0xFFD296, 0.18)
        case .earlyWake: return (0xFFE9CC, 0x4A3010, 0xFFBE82, 0.2)
        case .noJunkFood: return (0xD8F5E0, 0x143D22, 0x78DCA0, 0.18)
        }
    }

    func doneFill(dark: Bool) -> Color {
        dark ? Color(hex: pastel.dark).opacity(pastel.darkOpacity) : Color(hex: pastel.light)
    }

    func doneInk(dark: Bool) -> Color {
        dark ? Color.primary : Color(hex: pastel.ink)
    }
}

/// The day's habits: a tap checks one off or clears it. Context for the day's color, not a score.
struct HabitStrip: View {
    @Environment(Timeline.self) private var timeline
    let day: String
    @State private var choosing = false
    @State private var taps = 0

    var body: some View {
        let shown = (timeline.habits[day] ?? []).filter { $0.tracked }
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                SectionLabel("Habits")
                Spacer()
                Button("Choose") { choosing = true }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: Page.control, minHeight: Page.control, alignment: .trailing)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Choose which habits show")
            }
            // The first Kairo's chips: an outline until done, then the habit's own pastel.
            FlowLayout(spacing: 6) {
                ForEach(shown, id: \.habit) { state in
                    Button {
                        taps += 1
                        timeline.setHabit(state.habit, checked: !state.checked, on: day)
                    } label: {
                        HabitChip(habit: state.habit, label: state.label, done: state.checked)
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
    @Environment(Timeline.self) private var timeline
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

private struct HabitChip: View {
    @Environment(\.colorScheme) private var scheme
    let habit: HabitKind
    let label: String
    let done: Bool

    var body: some View {
        let dark = scheme == .dark
        HStack(spacing: 5) {
            Image(systemName: habit.symbol)
                .font(.caption.weight(.regular))
                .foregroundStyle(done ? habit.doneInk(dark: dark) : Color.secondary)
                .accessibilityHidden(true)
            Text(label)
                .font(.footnote.weight(.medium))
                .foregroundStyle(done ? habit.doneInk(dark: dark) : Color.primary)
                .multilineTextAlignment(.leading)
        }
        .padding(.horizontal, 12)
        .frame(minHeight: Page.chip)
        .background(done ? habit.doneFill(dark: dark) : Color.clear, in: Capsule())
        .overlay {
            Capsule().strokeBorder(done ? Color.clear : Color.primary.opacity(dark ? 0.2 : 0.14), lineWidth: 1)
        }
        .contentShape(Capsule())
    }
}
