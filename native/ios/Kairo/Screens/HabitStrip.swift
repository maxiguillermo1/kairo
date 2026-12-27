import SwiftUI

/// Each habit's outline symbol.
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
}

/// Chip rows sit 6 points apart, so a chip's hit area reaches 3 points past its look and meets
/// the next row's halfway. A chip answers across 36 points, not 44: 44 would take a taller look
/// or rows further apart, and both change the familiar strip.
let chipReach: CGFloat = 3

/// The day's habits: a tap checks one off or clears it. Context for the day's color, not a score.
struct HabitStrip: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.kairoTwo) private var two
    @Environment(\.pages) private var pages
    let day: String
    @State private var choosing = false
    @State private var taps = 0
    @Environment(\.accessibilityReduceMotion) private var lessMotion

    var body: some View {
        let shown = (timeline.habits[day] ?? []).filter { $0.tracked }
        Section {
            // Clear glass until done, then glass in the app's tint: one color for every habit, so the
            // moods stay the only colors on the day.
            GlassGroup {
                FlowLayout(spacing: pages ? 8 : 6) {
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
                    if pages {
                        Button { choosing = true } label: {
                            Image(systemName: "ellipsis").font(.footnote).modifier(ChipLook(filled: false))
                        }
                        .buttonStyle(PressStyle())
                        .accessibilityLabel("Choose which habits show")
                    }
                }
            }
            .padding(.vertical, pages ? 14 : 3)
            // One tick for a tap, none when a day's habits only arrive from storage.
            .sensoryFeedback(.selection, trigger: taps)
            .animation(Motion.unless(lessMotion, Motion.select), value: shown.map(\.checked))
            .sheet(isPresented: $choosing) {
                HabitChooser(day: day)
                    .presentationDetents([.medium, .large])
                    .showsProblems()
            }
        } header: {
            if !pages {
            HStack {
                SectionTitle("Habits")
                Spacer()
                Button("Choose".quiet(two)) { choosing = true }
                    .font(.footnote)
                    .reach(from: 18, limit: 10)
                    .accessibilityLabel("Choose which habits show")
            }
            .headerRow()
            }
        }
    }
}

/// Which habits show. Hiding one keeps the days it was checked off.
private struct HabitChooser: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.kairoTwo) private var two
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
                                Text("From the Health app")
                                    .font(.caption)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .foregroundStyle(Color.quiet)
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
            .onSheetPaper()
            .navigationTitle("Habits".quiet(two))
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
    let habit: HabitKind
    @Environment(\.pages) private var pages
    let label: String
    let done: Bool

    var body: some View {
        HStack(spacing: 5) {
            if pages {
                Text(label.lowercased()).font(.footnote).multilineTextAlignment(.leading)
            } else {
                Image(systemName: habit.symbol)
                    .font(.caption.weight(done ? .semibold : .regular))
                    .opacity(done ? 1 : 0.6)
                    .accessibilityHidden(true)
                Text(label)
                    .font(.caption.weight(done ? .semibold : .medium))
                    .multilineTextAlignment(.leading)
            }
        }
        .modifier(ChipLook(filled: done))
    }
}

/// The day's steps from Health against the goal: an outline until the goal is met, then filled.
/// A tap opens the goal. Nothing to check off: the count decides.
private struct StepsChip: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let day: String
    @State private var editing = false

    var body: some View {
        let count = timeline.stepCounts[day]
        let reached = count.map { stepsReached(steps: timeline.steps, count: $0) } ?? false
        Button { editing = true } label: {
            HStack(spacing: 5) {
                Image(systemName: reached ? "figure.walk.motion" : "figure.walk")
                    .font(.caption)
                Text(count.map { "\($0.formatted()) / \(timeline.steps.goal.formatted())" } ?? "Steps")
                    .font(.caption.weight(.medium))
                    .monospacedDigit()
            }
            .modifier(ChipLook(filled: reached))
            .animation(Motion.unless(lessMotion, Motion.select), value: reached)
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
                .presentationDetents([.height(280), .large])
        }
    }
}

/// The daily step goal, in steps of 500, and a way to hide Steps.
private struct StepsGoalSheet: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.kairoTwo) private var two
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            // It scrolls, and the sheet can be pulled up, so large text is never cut off.
            ScrollView { VStack(spacing: 16) {
                Stepper(value: Binding(
                    get: { Int(timeline.steps.goal) },
                    set: { timeline.setSteps(shown: true, goal: UInt32(clamping: $0)) }
                ), in: 1_000...50_000, step: 500) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Daily goal")
                            .font(.footnote)
                            .foregroundStyle(Color.quiet)
                        Text("\(timeline.steps.goal.formatted()) steps")
                            .font(.title3.weight(.semibold))
                            .monospacedDigit()
                            .contentTransition(.numericText())
                    }
                }
                // iOS never tells an app whether it may read Health, so the way to check is shown.
                Text("Steps come from the Health app. If they stay at 0, open Settings, then Health, then Data Access & Devices, then Kairo Native, and turn on Steps.")
                    .font(.caption)
                    .foregroundStyle(Color.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(role: .destructive) {
                    timeline.setSteps(shown: false, goal: timeline.steps.goal)
                    dismiss()
                } label: {
                    Text("Hide Steps").foregroundStyle(Color.alarm)
                }
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, Page.margin)
            .padding(.top, 8)
            }
            .background { SheetPaper() }
            .navigationTitle("Steps".quiet(two))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
