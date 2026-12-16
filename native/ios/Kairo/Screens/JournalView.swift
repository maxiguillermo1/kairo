import SwiftUI

/// Every day that has a mood, newest first, a month to a section. A tap opens the day.
struct JournalView: View {
    @Environment(Timeline.self) private var timeline

    var body: some View {
        Group {
            if timeline.journal.isEmpty {
                ContentUnavailableView("No days yet", systemImage: "book", description: Text("Pick a mood on Today and it shows up here."))
            } else {
                List {
                    ForEach(months, id: \.title) { month in
                        Section {
                            ForEach(month.entries, id: \.day) { entry in
                                JournalRow(entry: entry)
                                    .task {
                                        if entry.day == timeline.journal.last?.day {
                                            await timeline.loadMoreJournal()
                                        }
                                    }
                                    .listRowInsets(EdgeInsets(top: 8, leading: Page.margin, bottom: 8, trailing: Page.margin))
                                    // The line starts under the words, as the week's does.
                                    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 42 }
                            }
                        } header: {
                            // The month in the serif, as the year's month names are.
                            Text(month.title)
                                .font(Typeface.title(.headline))
                                .foregroundStyle(.primary)
                                .textCase(nil)
                        }
                    }
                }
                .listStyle(.plain)
            }
        }
    }

    /// The journal cut into months, newest first, as the entries already are. A day key starts
    /// with its month (`2026-12`), so the month's name is formatted once a month, not once a day.
    private var months: [JournalMonth] {
        var out: [JournalMonth] = []
        var lastMonth: Substring = ""
        for entry in timeline.journal {
            let month = entry.day.prefix(7)
            if month == lastMonth {
                out[out.count - 1].entries.append(entry)
            } else {
                lastMonth = month
                out.append(JournalMonth(title: DayKey.monthTitle(for: entry.day), entries: [entry]))
            }
        }
        return out
    }
}

private struct JournalMonth {
    let title: String
    var entries: [DayEntry]
}

/// A row holds only its entry, which is equal from one read of the journal to the next when the
/// day did not change, so SwiftUI leaves the row as drawn. A closure here would make every row new.
private struct JournalRow: View {
    @Environment(Timeline.self) private var timeline
    let entry: DayEntry
    /// Grows with the text, so "A+" set very large still sits inside its badge.
    @ScaledMetric(relativeTo: .subheadline) private var badge: CGFloat = 30
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button { timeline.pickedDay = entry.day } label: {
            // At very large text the badge sits over the words, so a note keeps the width to read.
            let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
            layout {
                Text(entry.mood.letter)
                    .font(.caption.weight(.bold))
                    .foregroundStyle(entry.mood.inkOnBloom)
                    .frame(minWidth: badge, minHeight: badge)
                    .background(entry.mood.bloom, in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                    Text(DayKey.weekdayAndDay(for: entry.day))
                        .font(Typeface.title(.subheadline))
                        .foregroundStyle(.primary)
                    if !entry.note.isEmpty {
                        // The person's own words are the content here, so they are not grayed, and
                        // they are in the serif, as they are where they were written.
                        Text(entry.note)
                            .font(.system(.subheadline, design: .serif))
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
