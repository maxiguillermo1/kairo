import SwiftUI

/// Every day that has a mood, newest first, a month to a section. A tap opens the day.
struct JournalView: View {
    @EnvironmentObject private var timeline: Timeline

    var body: some View {
        Group {
            if timeline.journal.isEmpty {
                ContentUnavailableView("No days yet", systemImage: "book", description: Text("Pick a mood on Today and it shows up here."))
            } else {
                List {
                    ForEach(months, id: \.title) { month in
                        Section(month.title) {
                            ForEach(month.entries, id: \.day) { entry in
                                JournalRow(entry: entry) { timeline.pickedDay = entry.day }
                            }
                        }
                    }
                }
                .listStyle(.plain)
            }
        }
    }

    /// The journal cut into months, newest first, as the entries already are.
    private var months: [JournalMonth] {
        var out: [JournalMonth] = []
        for entry in timeline.journal {
            let title = DayKey.monthTitle(for: entry.day)
            if out.last?.title == title {
                out[out.count - 1].entries.append(entry)
            } else {
                out.append(JournalMonth(title: title, entries: [entry]))
            }
        }
        return out
    }
}

private struct JournalMonth {
    let title: String
    var entries: [DayEntry]
}

private struct JournalRow: View {
    let entry: DayEntry
    let open: () -> Void
    /// Grows with the text, so "A+" set very large still sits inside its badge.
    @ScaledMetric(relativeTo: .subheadline) private var badge: CGFloat = 36

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: 12) {
                Text(entry.mood.letter)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(entry.mood.inkOnColor)
                    .frame(minWidth: badge, minHeight: badge)
                    .background(entry.mood.color, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 4) {
                    Text(DayKey.weekdayAndDay(for: entry.day))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                    if !entry.note.isEmpty {
                        // The person's own words are the content here, so they are not grayed.
                        Text(entry.note)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(3)
                    }
                }
            }
        }
        .accessibilityLabel("\(DayKey.short(for: entry.day)), mood \(entry.mood.letter), \(entry.mood.meaning)\(entry.note.isEmpty ? "" : ". \(entry.note)")")
    }
}
