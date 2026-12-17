import SwiftUI

/// "Your year": the quiet way into what can fairly be said about a year. A glass capsule beside
/// the average; the sentences wait behind it, so the year itself stays the whole screen.
struct YourYearButton: View {
    @State private var open = false
    let map: YearMap

    var body: some View {
        Button { open = true } label: {
            HStack(spacing: 3) {
                Text("Your \(String(map.year))")
                    .font(.system(.footnote, design: .serif).weight(.medium).italic())
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .accessibilityHidden(true)
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(.primary)
            .padding(.horizontal, 14)
            .frame(minHeight: Page.control)
            .contentShape(Capsule())
            .glass(!Swatch.now.plainer, in: Capsule())
            .reach(from: Page.control)
        }
        .buttonStyle(.plain)
        .accessibilityHint("A few things your days say about \(String(map.year))")
        #if DEBUG
        // A screenshot of Your year: a Debug build launched with `-KairoOpen yourYear`.
        .task { if UserDefaults.standard.string(forKey: "KairoOpen") == "yourYear" { open = true } }
        #endif
        .sheet(isPresented: $open) {
            YourYear(map: map)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }
}

/// Short sentences, each from arithmetic on the person's own grades and shown only when the days
/// hold it up (the core's `insight.rs`). Nothing explains why, and nothing is advice.
struct YourYear: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.dismiss) private var dismiss
    let map: YearMap

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(sentences.enumerated()), id: \.offset) { _, line in
                        // A sentence about the person's own year, in the serif their notes are in.
                        Text(line)
                            .font(Typeface.words)
                            .padding(.vertical, 4)
                    }
                    if let pattern = map.pattern {
                        // It went together with better days, which is not the same as causing them.
                        let icon = Text(Image(systemName: pattern.habit.symbol)).foregroundStyle(Color(hex: pattern.habit.vivid))
                        Text("\(icon) \(pattern.label) days averaged \(pattern.with)%, other days \(pattern.without)%.")
                            .font(Typeface.words)
                            .padding(.vertical, 4)
                            .accessibilityLabel("\(pattern.label) days averaged \(pattern.with) percent, other days \(pattern.without) percent")
                            .accessibilityIdentifier("habit-pattern")
                    }
                } footer: {
                    Text("Worked out from the days you gave a color. A day with no color is left out, not counted as low.")
                }
            }
            .navigationTitle(String(map.year))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private var sentences: [String] {
        (timeline.insights[Int(map.year)] ?? []).map(YourYear.words)
    }

    /// The words for one insight. Points are percentage points of the grade scale (A+ 100, F 50).
    static func words(_ insight: YearInsight) -> String {
        func points(_ n: Int32) -> String { abs(n) == 1 ? "1 point" : "\(abs(n)) points" }
        switch insight {
        case .sinceLastYear(let change, let wholeYear):
            if wholeYear {
                return change == 0 ? "This year averaged about the same as the year before." :
                    "This year averaged \(points(change)) \(change > 0 ? "higher" : "lower") than the year before."
            }
            return change == 0 ? "Your average is about the same as this time last year." :
                "Your average is \(points(change)) \(change > 0 ? "higher" : "lower") than this time last year."
        case .highestMonth(let month, let also, let percent):
            if let also {
                return "\(DayKey.monthName(Int(month))) and \(DayKey.monthName(Int(also))) were your highest months, at \(percent)%."
            }
            return "\(DayKey.monthName(Int(month))) was your highest month, at \(percent)%."
        case .steadiestMonth(let month):
            return "\(DayKey.monthName(Int(month))) was your steadiest month."
        case .weekends(let change):
            return "Your weekends averaged \(points(change)) \(change > 0 ? "higher" : "lower") than weekdays."
        }
    }
}
