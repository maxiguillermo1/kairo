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
                if timeline.steps.shown {
                    StepsChip(day: day)
                }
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
            List {
                if StepsReader.available {
                    Button {
                        timeline.setSteps(shown: !timeline.steps.shown, goal: timeline.steps.goal)
                    } label: {
                        HStack(spacing: 12) {
                            DoneMark(done: timeline.steps.shown)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Steps")
                                    .foregroundStyle(.primary)
                                Text("From the Health app, against a goal you set")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Steps")
                    .accessibilityValue(timeline.steps.shown ? "Shown" : "Hidden")
                    .accessibilityAddTraits(timeline.steps.shown ? [.isSelected] : [])
                }
                ForEach(timeline.habits[day] ?? [], id: \.habit) { state in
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

/// The day's steps from Health against the goal: an outline until the goal is met, then filled.
/// A tap opens the goal. Nothing to check off: the count decides.
private struct StepsChip: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var phase
    let day: String
    @State private var editing = false

    var body: some View {
        let count = timeline.stepCounts[day]
        let reached = count.map { stepsReached(steps: timeline.steps, count: $0) } ?? false
        let dark = scheme == .dark
        Button { editing = true } label: {
            HStack(spacing: 5) {
                Image(systemName: reached ? "figure.walk.motion" : "figure.walk")
                    .font(.caption)
                Text(count.map { "\($0.formatted()) / \(timeline.steps.goal.formatted())" } ?? "Steps")
                    .font(.footnote.weight(.medium))
                    .monospacedDigit()
            }
            .foregroundStyle(reached ? Steps.ink(dark: dark) : Color.primary)
            .padding(.horizontal, 12)
            .frame(minHeight: Page.chip)
            .background(reached ? Steps.fill(dark: dark) : Color.clear, in: Capsule())
            .overlay {
                Capsule().strokeBorder(reached ? Color.clear : Color.primary.opacity(dark ? 0.2 : 0.14), lineWidth: 1)
            }
            .contentShape(Capsule())
            .animation(.snappy(duration: 0.3), value: reached)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("Steps")
        .accessibilityValue(count.map { "\($0) of \(timeline.steps.goal)\(reached ? ", goal reached" : "")" } ?? "not read yet")
        .accessibilityHint("Opens the daily goal")
        .sensoryFeedback(.success, trigger: reached) { was, now in !was && now }
        // Read when shown, when Kairo comes back to the front, and every two minutes while open.
        .task(id: "\(day) \(phase == .active)") {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await timeline.readSteps(on: day)
                try? await Task.sleep(for: .seconds(120))
            }
        }
        .sheet(isPresented: $editing) {
            StepsGoalSheet()
                .presentationDetents([.height(220)])
        }
    }
}

extension Steps {
    /// The same mint as No Junk Food: steps are a habit, not a mood.
    static func fill(dark: Bool) -> Color {
        dark ? Color(hex: 0x78DCA0).opacity(0.22) : Color(hex: 0xD8F5E0)
    }

    static func ink(dark: Bool) -> Color {
        dark ? Color.primary : Color(hex: 0x143D22)
    }
}

/// The daily step goal, in steps of 500, and a way to hide Steps.
private struct StepsGoalSheet: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                Stepper(value: Binding(
                    get: { Int(timeline.steps.goal) },
                    set: { timeline.setSteps(shown: true, goal: UInt32(clamping: $0)) }
                ), in: 1_000...50_000, step: 500) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Daily goal")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Text("\(timeline.steps.goal.formatted()) steps")
                            .font(.title3.weight(.semibold))
                            .monospacedDigit()
                            .contentTransition(.numericText())
                    }
                }
                Button("Hide Steps", role: .destructive) {
                    timeline.setSteps(shown: false, goal: timeline.steps.goal)
                    dismiss()
                }
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, Page.margin)
            .padding(.top, 8)
            .navigationTitle("Steps")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
