import SwiftUI

/// The year in color: twelve months, one cell a day. This is the product.
struct YearView: View {
    @EnvironmentObject private var timeline: Timeline

    private let columns = [GridItem(.adaptive(minimum: 150, maximum: 260), spacing: 18, alignment: .top)]

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                if let map = timeline.yearMap, Int(map.year) == timeline.shownYear {
                    let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
                    LazyVGrid(columns: columns, spacing: 22) {
                        ForEach(map.months, id: \.month) { month in
                            MonthMap(
                                year: timeline.shownYear,
                                shape: month,
                                days: moods[Int(month.month)] ?? [],
                                today: timeline.today,
                                picked: timeline.pickedDay
                            ) { key in
                                timeline.pickedDay = key
                            }
                            .id(Int(month.month))
                        }
                    }
                    .padding()
                    Legend().padding(.bottom, 24)
                } else {
                    ProgressView().padding(.top, 80)
                }
            }
            // This year opens on this month; another year opens at January.
            .task(id: timeline.yearMap?.year) {
                guard let map = timeline.yearMap, Int(map.year) == DayKey.year(of: timeline.today) else { return }
                scroll.scrollTo(DayKey.month(of: timeline.today), anchor: .center)
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { timeline.show(year: timeline.shownYear - 1) } label: {
                    Image(systemName: "chevron.left")
                }
                .accessibilityLabel("Previous year")
                Button { timeline.show(year: timeline.shownYear + 1) } label: {
                    Image(systemName: "chevron.right")
                }
                .accessibilityLabel("Next year")
                .disabled(timeline.shownYear >= DayKey.year(of: timeline.today))
            }
        }
    }
}

/// One month, drawn in a single pass. A tap finds its day from where it landed.
struct MonthMap: View {
    let year: Int
    let shape: MonthShape
    let days: [DayMood]
    let today: String
    let picked: String?
    let pick: (String) -> Void

    private static let gap: CGFloat = 3

    private var name: String {
        DayKey.monthName(Int(shape.month))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
                .accessibilityLabel("\(name) \(String(year))")
                .accessibilityValue("\(days.count) of \(shape.days) days have a mood")
            GeometryReader { space in
                let cell = (space.size.width - MonthMap.gap * 6) / 7
                Canvas { context, _ in
                    let moods = Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), $0.mood) })
                    for day in 1...Int(shape.days) {
                        let rect = frame(of: day, cell: cell)
                        let path = Path(roundedRect: rect, cornerRadius: cell * 0.28, style: .continuous)
                        if let mood = moods[day] {
                            context.fill(path, with: .color(mood.color))
                        } else {
                            context.fill(path, with: .color(.primary.opacity(0.07)))
                        }
                        let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                        if key == picked {
                            context.stroke(path, with: .color(.primary), lineWidth: 2)
                        } else if key == today {
                            context.stroke(path, with: .color(.primary.opacity(0.55)), lineWidth: 1.5)
                        }
                    }
                }
                .contentShape(Rectangle())
                .gesture(
                    SpatialTapGesture().onEnded { tap in
                        if let day = day(at: tap.location, cell: cell) {
                            pick(DayKey.key(year: year, month: Int(shape.month), day: day))
                        }
                    }
                )
                // The drawing is one picture to VoiceOver, so each day is given to it here: a button
                // where its cell is, read as the date and its mood. Built only when something asks.
                .accessibilityChildren {
                    ZStack(alignment: .topLeading) {
                        ForEach(1...Int(shape.days), id: \.self) { day in
                            let rect = frame(of: day, cell: cell)
                            let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                            // Named before it is placed, so the element is the cell and not the
                            // whole month, which is the space `position` takes.
                            Rectangle()
                                .frame(width: rect.width, height: rect.height)
                                .accessibilityLabel(spoken(day: day, key: key))
                                .accessibilityAddTraits(.isButton)
                                .accessibilityAction { pick(key) }
                                .position(x: rect.midX, y: rect.midY)
                        }
                    }
                }
            }
            .aspectRatio(7.0 / CGFloat(rows), contentMode: .fit)
        }
        .accessibilityElement(children: .contain)
    }

    /// "Saturday, December 12, mood B, Good, today", or "…, no mood".
    private func spoken(day: Int, key: String) -> String {
        let mood = days.first { Int($0.dayOfMonth) == day }?.mood
        let held = mood.map { "mood \($0.letter), \($0.meaning)" } ?? "no mood"
        return "\(DayKey.title(for: key)), \(held)\(key == today ? ", today" : "")"
    }

    private var rows: Int {
        (Int(shape.firstWeekday) + Int(shape.days) + 6) / 7
    }

    private func frame(of day: Int, cell: CGFloat) -> CGRect {
        let slot = Int(shape.firstWeekday) + day - 1
        let step = cell + MonthMap.gap
        return CGRect(x: CGFloat(slot % 7) * step, y: CGFloat(slot / 7) * step, width: cell, height: cell)
    }

    private func day(at point: CGPoint, cell: CGFloat) -> Int? {
        let step = cell + MonthMap.gap
        guard step > 0, point.x >= 0, point.y >= 0 else { return nil }
        let slot = Int(point.y / step) * 7 + min(Int(point.x / step), 6)
        let day = slot - Int(shape.firstWeekday) + 1
        return (1...Int(shape.days)).contains(day) ? day : nil
    }
}

/// The six grades and their colors, best first.
private struct Legend: View {
    var body: some View {
        HStack(spacing: 14) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                HStack(spacing: 5) {
                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                        .fill(grade.color)
                        .frame(width: 14, height: 14)
                    Text(grade.letter)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Colors run from A plus, dark green, to F, red")
    }
}

/// This month's map under Today's editor: the day just graded takes its place in the month.
struct ThisMonth: View {
    @EnvironmentObject private var timeline: Timeline

    var body: some View {
        let year = DayKey.year(of: timeline.today)
        let month = DayKey.month(of: timeline.today)
        if let map = timeline.yearMap, Int(map.year) == year, let shape = map.months.first(where: { Int($0.month) == month }) {
            MonthMap(
                year: year,
                shape: shape,
                days: map.days.filter { Int($0.month) == month },
                today: timeline.today,
                picked: nil
            ) { key in
                if key != timeline.today { timeline.pickedDay = key }
            }
            .frame(maxWidth: 320)
        }
    }
}
