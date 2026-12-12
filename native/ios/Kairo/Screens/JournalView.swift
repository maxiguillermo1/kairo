import SwiftUI

/// Every day that has a mood, newest first. A tap opens the day.
struct JournalView: View {
    @EnvironmentObject private var timeline: Timeline

    var body: some View {
        Group {
            if timeline.journal.isEmpty {
                ContentUnavailableView("No days yet", systemImage: "book", description: Text("Pick a mood on Today and it shows up here."))
            } else {
                List(timeline.journal, id: \.day) { entry in
                    Button {
                        timeline.pickedDay = entry.day
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Text(entry.mood.letter)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(entry.mood.inkOnColor)
                                .frame(width: 36, height: 36)
                                .background(entry.mood.color, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            VStack(alignment: .leading, spacing: 4) {
                                Text(DayKey.short(for: entry.day))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                if !entry.note.isEmpty {
                                    Text(entry.note)
                                        .font(.body)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(3)
                                }
                            }
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel("\(DayKey.short(for: entry.day)), mood \(entry.mood.letter), \(entry.mood.meaning)\(entry.note.isEmpty ? "" : ". \(entry.note)")")
                }
                .listStyle(.plain)
            }
        }
    }
}
