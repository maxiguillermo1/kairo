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
private struct MonthMap: View {
    let year: Int
    let shape: MonthShape
    let days: [DayMood]
    let today: String
    let picked: String?
    let pick: (String) -> Void

    private static let gap: CGFloat = 3

    private var name: String {
        DayKey.calendar.monthSymbols[Int(shape.month) - 1]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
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
            }
            .aspectRatio(7.0 / CGFloat(rows), contentMode: .fit)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name) \(String(year)), \(days.count) of \(shape.days) days have a mood")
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
