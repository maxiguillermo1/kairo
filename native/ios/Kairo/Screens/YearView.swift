import SwiftUI

/// The year in color: twelve months, one cell a day. This is the product.
struct YearView: View {
    @EnvironmentObject private var timeline: Timeline

    var body: some View {
        GeometryReader { space in
            ScrollViewReader { scroll in
                ScrollView {
                    if let map = timeline.yearMaps[timeline.shownYear] {
                        let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
                        LazyVGrid(columns: YearView.columns(for: space.size.width, letters: letters), spacing: 22) {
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
                .task(id: timeline.yearMaps[timeline.shownYear]?.year) {
                    guard timeline.yearMaps[timeline.shownYear] != nil, timeline.shownYear == DayKey.year(of: timeline.today) else { return }
                    scroll.scrollTo(DayKey.month(of: timeline.today), anchor: .center)
                }
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { timeline.show(year: timeline.shownYear - 1) } label: {
                    Label("Previous year", systemImage: "chevron.left")
                }
                .accessibilityValue(String(timeline.shownYear))
                Button { timeline.show(year: timeline.shownYear + 1) } label: {
                    Label("Next year", systemImage: "chevron.right")
                }
                .accessibilityValue(String(timeline.shownYear))
                .disabled(timeline.shownYear >= DayKey.year(of: timeline.today))
            }
        }
    }

    /// An even number of month columns, so the year divides cleanly down the middle of a wide
    /// screen and where the iPhone Duo folds: two, or four when each month would still be wide.
    /// Three months across, as in the first Kairo, so the whole year reads at a glance; four on a
    /// wide screen. With letters in the days (Differentiate Without Color) two, so a letter is big
    /// enough to read.
    static func columns(for width: CGFloat, letters: Bool) -> [GridItem] {
        let count = letters ? 2 : (width >= 840 ? 4 : 3)
        return Array(repeating: GridItem(.flexible(maximum: 320), spacing: 14, alignment: .top), count: count)
    }

    @Environment(\.accessibilityDifferentiateWithoutColor) private var withoutColor

    private var letters: Bool {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "KairoLetters") { return true }
        #endif
        return withoutColor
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

    /// The system setting for people who cannot tell the colors apart: each cell then says its grade.
    @Environment(\.accessibilityDifferentiateWithoutColor) private var withoutColor
    @Environment(\.dynamicTypeSize) private var textSize

    private static let gap: CGFloat = 3
    /// Sunday first, as the core lays the weeks out.
    private static let weekdays = ["S", "M", "T", "W", "T", "F", "S"]

    private var name: String {
        DayKey.monthName(Int(shape.month))
    }

    /// Letters in the cells: the setting above, or a Debug build launched with `-KairoLetters YES`
    /// so a screenshot can show them.
    private var letters: Bool {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "KairoLetters") { return true }
        #endif
        return withoutColor
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(DayKey.monthShort(Int(shape.month)))
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
                .accessibilityLabel("\(name) \(String(year))")
                .accessibilityValue("\(days.count) of \(shape.days) days have a mood")
            if !textSize.isAccessibilitySize {
                HStack(spacing: MonthMap.gap) {
                    ForEach(Array(MonthMap.weekdays.enumerated()), id: \.offset) { _, letter in
                        Text(letter)
                            .font(.system(size: 8, weight: .medium))
                            .foregroundStyle(.tertiary)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.bottom, -4)
                .accessibilityHidden(true)
            }
            GeometryReader { space in
                let cell = (space.size.width - MonthMap.gap * 6) / 7
                Canvas { context, _ in
                    let moods = Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), $0.mood) })
                    for day in 1...Int(shape.days) {
                        let rect = frame(of: day, cell: cell)
                        // The first Kairo's days: a circle, in the grade's bloom.
                        let path = Path(ellipseIn: rect)
                        let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                        if let mood = moods[day] {
                            context.fill(
                                path,
                                with: .linearGradient(
                                    Gradient(stops: mood.bloomStops),
                                    startPoint: CGPoint(x: rect.minX, y: rect.minY),
                                    endPoint: CGPoint(x: rect.maxX, y: rect.maxY)
                                )
                            )
                            // A letter, or the day's number where a cell is big enough to read it.
                            let mark: String? = letters ? mood.letter : (cell >= 22 ? String(day) : nil)
                            if let mark {
                                let text = Text(mark)
                                    .font(.system(size: cell * (letters ? 0.46 : 0.4), weight: .bold))
                                    .foregroundStyle(mood.inkOnBloom)
                                context.draw(text, at: CGPoint(x: rect.midX, y: rect.midY))
                            }
                        } else {
                            context.fill(path, with: .color(.primary.opacity(key > today ? DayPaint.dayToComeOpacity : DayPaint.emptyDayOpacity)))
                            if cell >= 22 {
                                let text = Text(String(day))
                                    .font(.system(size: cell * 0.4, weight: .regular))
                                    .foregroundStyle(Color.primary.opacity(key > today ? 0.35 : 0.6))
                                context.draw(text, at: CGPoint(x: rect.midX, y: rect.midY))
                            }
                        }
                        if key == picked {
                            context.stroke(Path(ellipseIn: rect.insetBy(dx: -1, dy: -1)), with: .color(.primary), lineWidth: 2)
                        } else if key == today {
                            context.stroke(Path(ellipseIn: rect.insetBy(dx: -1, dy: -1)), with: .color(.primary.opacity(0.6)), lineWidth: 1.5)
                        }
                    }
                }
                .contentShape(Rectangle())
                .gesture(
                    SpatialTapGesture().onEnded { tap in
                        if let day = day(at: tap.location, cell: cell) {
                            let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                            if key <= today { pick(key) }
                        }
                    }
                )
                // The drawing is one picture to VoiceOver, so each day is given to it here: a button
                // where its cell is, read as the date and its mood. Built only when something asks.
                // Days still to come are not days yet: they have no button.
                .accessibilityChildren {
                    ZStack(alignment: .topLeading) {
                        ForEach(1...Int(shape.days), id: \.self) { day in
                            let rect = frame(of: day, cell: cell)
                            let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                            if key <= today {
                                // Named before it is placed, so the element is the cell and not the
                                // whole month, which is the space `position` takes.
                                Rectangle()
                                    .frame(width: rect.width, height: rect.height)
                                    .accessibilityLabel(spoken(day: day, key: key))
                                    .accessibilityAddTraits(key == picked ? [.isButton, .isSelected] : .isButton)
                                    .accessibilityAction { pick(key) }
                                    .position(x: rect.midX, y: rect.midY)
                            }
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
    @ScaledMetric(relativeTo: .caption) private var swatch: CGFloat = 14

    var body: some View {
        ViewThatFits {
            HStack(spacing: 14) { keys(MoodGrade.all) }
            // At large text the six do not fit one line: three and three.
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 14) { keys(Array(MoodGrade.all.prefix(3))) }
                HStack(spacing: 14) { keys(Array(MoodGrade.all.suffix(3))) }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Colors: " + MoodGrade.all.map { "\($0.letter == "A+" ? "A plus" : $0.letter) \($0.colorName)" }.joined(separator: ", "))
    }

    private func keys(_ grades: [MoodGrade]) -> some View {
        ForEach(grades, id: \.self) { grade in
            HStack(spacing: 5) {
                Circle()
                    .fill(grade.bloom)
                    .frame(width: swatch, height: swatch)
                Text(grade.letter)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// This month's map under Today's editor: the day just graded takes its place in the month.
struct ThisMonth: View {
    @EnvironmentObject private var timeline: Timeline

    var body: some View {
        let year = DayKey.year(of: timeline.today)
        let month = DayKey.month(of: timeline.today)
        if let map = timeline.yearMaps[year], let shape = map.months.first(where: { Int($0.month) == month }) {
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
