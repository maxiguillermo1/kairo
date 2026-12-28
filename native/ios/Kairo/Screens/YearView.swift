import SwiftUI

/// The calendar: the whole year in color, one month, or one week. The bar is the title between two
/// arrows and nothing else (Maxi, 2026-12-23: as minimal as possible): the title is a menu that
/// switches between them and shares the year, and the arrows move by the one showing.
struct YearView: View {
    @Environment(\.moodPalette) private var palette
    @Environment(Timeline.self) private var timeline
    @Environment(\.kairoTwo) private var shaped
    @Environment(\.pages) private var pages
    @Environment(\.pageRoom) private var room
    @Environment(\.dynamicTypeSize) private var textSize
    /// Pages: each day a dot of ink, bigger the better it was, with no color.
    @AppStorage("pagesInk") private var ink = false
    @Environment(Bookmark.self) private var bookmark
    /// The open Duo has no tabs, so there the title's menu also leads to the journal.
    var pane: Binding<RootView.LeftPane>? = nil

    var body: some View {
        Group {
            switch timeline.span {
            case .year: year
            case .month: month
            case .week:
                if pages { PagesWeek { pagesHeader } } else { WeekList() }
            }
        }
        // A swipe does what the arrows do. The end of a press-and-drag is not one.
        .background(TouchReader(reads: .swipes { by in
            guard scrubbed == nil, by < 0 || !timeline.calendarAtToday else { return }
            step(by)
        }))
        .modifier(OnPaper())
        .navigationTitle(title.quiet(shaped))
        .navigationBarTitleDisplayMode(.inline)
        .modifier(PlaceMenu(pane: pane) {
            if timeline.span == .year, let map = timeline.yearMaps[timeline.shownYear] {
                Button("Share Year", systemImage: "square.and.arrow.up") { bookmark.sharing = map }
            }
        })
        .toolbar {
            // One arrow a side, so neither moves under a finger when the other comes or goes.
            ToolbarItem(placement: .topBarLeading) {
                Button { step(-1) } label: {
                    Label("Previous \(spanWord)", systemImage: "chevron.left")
                }
                .accessibilityValue(title)
            }
            // Only when there is somewhere forward to go.
            if !timeline.calendarAtToday {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { step(1) } label: {
                        Label("Next \(spanWord)", systemImage: "chevron.right")
                    }
                    .accessibilityValue(title)
                }
            }
        }
        #if DEBUG
        // A screenshot of the share card: a Debug build launched with `-KairoCard YES`.
        .overlay {
            if UserDefaults.standard.bool(forKey: "KairoCard"), let map = timeline.yearMaps[timeline.shownYear] {
                YearCard(map: map, today: timeline.today, format: UserDefaults.standard.string(forKey: "KairoCardFormat") == "tall" ? .tall : .square)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .shadow(radius: 12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.black.opacity(0.3))
            }
        }
        #endif
        #if DEBUG
        // A screenshot of Share Year: a Debug build launched with `-KairoOpen share`.
        .task(id: timeline.yearMaps[timeline.shownYear]?.year) {
            if UserDefaults.standard.string(forKey: "KairoOpen") == "share", bookmark.sharing == nil {
                bookmark.sharing = timeline.yearMaps[timeline.shownYear]
            }
        }
        #endif
        // A switch of span or a step is a quick cross-fade, not a slide: the place is the same.
        .animation(lessMotion ? nil : .easeInOut(duration: 0.2), value: timeline.span)
    }

    /// Pages' own header: how many days are written, the title as the menu, and the arrows.
    private var pagesHeader: some View {
        let map = timeline.yearMaps[timeline.shownYear]
        // The place is kept by what shows, so another month never opens where this one was scrolled.
        return PageHeader(eyebrow: written(map)) {
            Menu {
                PlacePicker(pane: pane)
                if timeline.span == .year {
                    Button(ink ? "In Color" : "In Ink", systemImage: ink ? "circle.hexagongrid" : "circle.fill") { ink.toggle() }
                }
            } label: {
                BigTitle(text: pagesTitle, opens: true)
            }
            .accessibilityIdentifier("pages-title")
            .accessibilityLabel(title)
            .accessibilityHint("Shows the year, the month or the week")
        } buttons: {
            if beside, let map { YearFoot(map: map, beside: true).padding(.trailing, Space.s) }
            RoundButton(symbol: "chevron.left", label: "Previous \(spanWord)", value: title) { step(-1) }
            if !timeline.calendarAtToday {
                RoundButton(symbol: "chevron.right", label: "Next \(spanWord)", value: title) { step(1) }
            }
            if timeline.span == .year, let map {
                RoundButton(symbol: "square.and.arrow.up", label: "Share Year") { bookmark.sharing = map }
            }
        }
        .background(ScrollKeeper(spot: "\(spanWord) \(title)"))
    }

    /// "december", without the year the line above it says when it is another one.
    private var pagesTitle: String {
        switch timeline.span {
        case .year: return title
        case .month: return DayKey.monthName(DayKey.month(of: timeline.calendarDay))
        case .week: return timeline.week.contains { $0.day == timeline.today } ? "this week" : title
        }
    }

    private func written(_ map: YearMap?) -> String {
        guard let map else { return " " }
        switch timeline.span {
        case .year:
            let come = (try? daysSoFar(year: map.year, today: timeline.today)) ?? 0
            return map.days.isEmpty ? "nothing written yet" : "\(map.days.count) of \(Pages.days(Int(come)))"
        case .month:
            let number = DayKey.month(of: timeline.calendarDay)
            return "\(String(map.year)) · \(Pages.days(map.days.filter { Int($0.month) == number }.count))"
        case .week:
            return "\(Pages.days(timeline.week.filter { $0.entry != nil }.count)) written"
        }
    }

    /// The average goes beside the title where the page is half the upright Duo.
    private var beside: Bool { room.paired && room.tight && !textSize.isAccessibilitySize }

    private var margin: CGFloat { pages ? Sheet.margin : Page.margin }

    @Environment(\.accessibilityReduceMotion) private var lessMotion
    /// Which way the last arrow went, so the next year slides in from that side.
    @State private var forward = true

    /// An arrow: the next year, month or week slides in from the side it was asked for.
    private func step(_ by: Int) {
        forward = by > 0
        withAnimation(Motion.unless(lessMotion, Motion.settle)) {
            timeline.step(by: by)
        }
    }

    /// Press and drag across the year: the day under the finger, and where the finger is. Looking
    /// only: letting go changes and opens nothing.
    @State private var scrubbed: String?
    @State private var finger = Finger()
    /// Debug builds launched with `-KairoProbe YES` keep the days a drag looked at, so a UI test
    /// can see after letting go that the preview showed them. Nothing else reads it.
    @State private var looked: [String] = []
    /// month → where its days are drawn, in the year grid's space.
    @State private var monthFrames: [Int: CGRect] = [:]

    /// "2026", "December 2026" or "Dec 6 – 12, 2026".
    private var title: String {
        switch timeline.span {
        case .year:
            return String(timeline.shownYear)
        case .month:
            return DayKey.monthTitle(for: timeline.calendarDay)
        case .week:
            guard let first = timeline.week.first?.day, let last = timeline.week.last?.day else {
                return DayKey.monthTitle(for: timeline.calendarDay)
            }
            return DayKey.weekTitle(from: first, to: last)
        }
    }

    private var spanWord: String {
        switch timeline.span {
        case .year: return "year"
        case .month: return "month"
        case .week: return "week"
        }
    }

    private var year: some View {
        GeometryReader { space in
            ScrollViewReader { scroll in
                ScrollView {
                    if pages {
                        pagesHeader
                            .padding(.horizontal, margin)
                            .padding(.bottom, room.tight ? 14 : 26)
                    }
                    Group {
                    if let map = timeline.yearMaps[timeline.shownYear] {
                        let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
                        LazyVGrid(columns: YearView.columns(for: space.size.width, letters: letters, gap: pages ? (room.paired ? 16 : 22) : 14, across: pages ? room.months : nil), spacing: pages ? (room.tight ? 10 : Space.l) : Space.m) {
                            ForEach(map.months, id: \.month) { month in
                                MonthMap(
                                    year: timeline.shownYear,
                                    shape: month,
                                    days: moods[Int(month.month)] ?? [],
                                    today: timeline.today,
                                    picked: timeline.pickedDay,
                                    // Only the month the finger is in hears which day it is,
                                    // so a drag redraws the months it enters and leaves.
                                    looking: scrubbed.flatMap { DayKey.month(of: $0) == Int(month.month) ? $0 : nil },
                                    drawn: { monthFrames[Int(month.month)] = $0 },
                                    ink: pages && ink
                                ) { key in
                                    timeline.pickedDay = key
                                }
                                .equatable()
                                .id(Int(month.month))
                            }
                        }
                        .coordinateSpace(.named(YearView.grid))
                        .notesShown("year")
                        .background(TouchReader(reads: .press(look)))
                        .onDisappear { scrubbed = nil }
                        .overlay {
                            GeometryReader { grid in ScrubLabel(key: scrubbed, map: map, width: grid.size.width, finger: finger) }
                        }
                        .overlay(alignment: .bottomTrailing) { probe }
                        #if DEBUG
                        .task(id: monthFrames.count) {
                            if let key = YearView.heldDay, let point = center(of: key) {
                                finger.at = point
                                scrubbed = key
                            }
                        }
                        #endif
                        .sensoryFeedback(.selection, trigger: scrubbed) { _, now in now != nil }
                        .padding(.horizontal, margin)
                        .padding(.top, Space.xs)
                        if pages {
                            if !beside {
                            YearFoot(map: map)
                                .padding(.horizontal, margin)
                                .padding(.top, room.tight ? 10 : 20)
                                .padding(.bottom, room.foot)
                            }
                        } else {
                        Legend()
                            .padding(.top, Space.m)
                        // The average and Your year as two rows of one grouped section, as Settings
                        // sets rows.
                        let reflects = map.pattern != nil || !(timeline.insights[timeline.shownYear] ?? []).isEmpty
                        RowGroup {
                            AverageLine(map: map)
                            if reflects {
                                Divider().padding(.leading, 16)
                                YourYearButton(map: map)
                            }
                        }
                        .padding(.horizontal, Page.margin)
                        .padding(.top, Space.m)
                        .padding(.bottom, Space.l)
                        }
                    } else {
                        ProgressView().padding(.top, 80)
                    }
                    }
                    // A year is a place: the next one comes in from the side the arrow pointed.
                    .id(timeline.shownYear)
                    .transition(.asymmetric(
                        insertion: .push(from: forward ? .trailing : .leading),
                        removal: .opacity
                    ))
                }
                .scrollDisabled(scrubbed != nil)
                // The whole year fits most iPhones, so it opens at January and moves only as far as it
                // must for this month to show: on a small screen, or with letters in the days.
                .task(id: timeline.yearMaps[timeline.shownYear]?.year) {
                    // Pages opens at its title.
                    guard !pages else { return }
                    guard timeline.yearMaps[timeline.shownYear] != nil, timeline.shownYear == DayKey.year(of: timeline.today) else { return }
                    scroll.scrollTo(DayKey.month(of: timeline.today))
                }
            }
        }
    }

    nonisolated static let grid = "yearGrid"

    /// Hold a moment, then drag: each day under the finger shows its date and mood above it.
    /// Nil when the finger has gone.
    private func look(at point: CGPoint?) {
        guard let point else {
            scrubbed = nil
            return
        }
        finger.at = point
        guard let key = day(at: point), key <= timeline.today, key != scrubbed else { return }
        scrubbed = key
        #if DEBUG
        if YearView.probing {
            if looked.isEmpty { MonthDraws.count = 0 }
            looked.append(key)
        }
        #endif
    }

    #if DEBUG
    static let probing = UserDefaults.standard.bool(forKey: "KairoProbe")
    /// `-KairoScrub 2026-09-15`: the preview held over that day with no finger, so a screenshot can
    /// show how it is drawn, apart from whether a drag reaches it.
    static let heldDay = UserDefaults.standard.string(forKey: "KairoScrub")

    /// The middle of `key`'s cell in the year grid's space, once its month has been drawn.
    private func center(of key: String) -> CGPoint? {
        let month = DayKey.month(of: key)
        guard let frame = monthFrames[month],
              let shape = timeline.yearMaps[timeline.shownYear]?.months.first(where: { Int($0.month) == month }),
              let dayOfMonth = Int(key.suffix(2)) else { return nil }
        let gap = MonthMap.smallGap
        let cell = (frame.width - gap * 6) / 7
        let slot = Int(shape.firstWeekday) + dayOfMonth - 1
        return CGPoint(
            x: frame.minX + CGFloat(slot % 7) * (cell + gap) + cell / 2,
            y: frame.minY + CGFloat(slot / 7) * (cell + gap) + cell / 2
        )
    }
    #endif

    @ViewBuilder
    private var probe: some View {
        #if DEBUG
        if YearView.probing {
            Text(looked.isEmpty ? "none" : "\(looked.count) \(looked.first!) \(looked.last!) \(MonthDraws.count)")
                .font(.system(size: 1))
                .opacity(0.01)
                .accessibilityIdentifier("scrub-looked")
            // The palette the year was handed, so a test can see a choice in Settings reach it.
            Text("palette \(palette.rawValue)")
                .font(.system(size: 1))
                .opacity(0.01)
                .accessibilityIdentifier("year-palette")
        }
        #endif
    }

    /// The day under a point of the year grid, from where each month drew its days.
    private func day(at point: CGPoint) -> String? {
        for (month, frame) in monthFrames where frame.contains(point) {
            guard let shape = timeline.yearMaps[timeline.shownYear]?.months.first(where: { Int($0.month) == month }) else { continue }
            let local = CGPoint(x: point.x - frame.minX, y: point.y - frame.minY)
            if let day = MonthMap.day(at: local, width: frame.width, gap: MonthMap.smallGap, shape: shape) {
                return DayKey.key(year: timeline.shownYear, month: month, day: day)
            }
        }
        return nil
    }

    /// One month, its days big enough to carry their numbers.
    private var month: some View {
        GeometryReader { space in monthPage(room.paired ? space.size.height : nil) }
    }

    /// `height` is the page's when two are open: the month is then no wider than lets it all show.
    private func monthPage(_ height: CGFloat?) -> some View {
        ScrollView {
            let number = DayKey.month(of: timeline.calendarDay)
            if pages {
                pagesHeader
                    .padding(.horizontal, margin)
                    .padding(.bottom, room.tight ? 14 : 26)
            }
            if let map = timeline.yearMaps[timeline.shownYear], let shape = map.months.first(where: { Int($0.month) == number }) {
                MonthMap(
                    year: timeline.shownYear,
                    shape: shape,
                    days: map.days.filter { Int($0.month) == number },
                    today: timeline.today,
                    picked: timeline.pickedDay,
                    size: .month
                ) { key in
                    timeline.pickedDay = key
                }
                .notesShown("month")
                .frame(maxWidth: height.map { min(520, max(260, ($0 - 150) / 6 * 7)) } ?? 520)
                .padding(.horizontal, margin)
                .padding(.top, Space.xs)
                .frame(maxWidth: .infinity)
                if pages {
                    PileKey().padding(.top, beside ? Space.s : Space.xl)
                    if !beside {
                        YearFoot(map: map)
                            .padding(.horizontal, margin)
                            .padding(.top, Space.xl)
                            .padding(.bottom, room.foot)
                    }
                } else {
                    Legend()
                        .padding(.top, Space.l)
                    RowGroup { AverageLine(map: map) }
                        .padding(.horizontal, Page.margin)
                        .padding(.top, Space.m)
                        .padding(.bottom, Space.l)
                }
            } else {
                ProgressView().padding(.top, 80)
            }
        }
    }

    /// Three months across, as in the first Kairo, so the whole year reads at a glance; four on a
    /// wide screen. With letters in the days (Differentiate Without Color) two, so a letter is big
    /// enough to read.
    static func columns(for width: CGFloat, letters: Bool, gap: CGFloat = 14, across: Int? = nil) -> [GridItem] {
        let count = letters ? 2 : across ?? (width >= 840 ? 4 : 3)
        return Array(repeating: GridItem(.flexible(maximum: 320), spacing: gap, alignment: .top), count: count)
    }

    @Environment(\.accessibilityDifferentiateWithoutColor) private var withoutColor

    private var letters: Bool {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "KairoLetters") { return true }
        #endif
        return withoutColor
    }
}

/// Where the finger is during a press-and-drag. Its own object, read only by `ScrubLabel`, so the
/// finger moving within a day redraws the label and nothing else.
@Observable @MainActor
final class Finger {
    var at: CGPoint = .zero
}

/// The day under a press-and-drag, its date and mood, above the finger.
private struct ScrubLabel: View {
    @Environment(\.moodPalette) private var palette
    let key: String?
    let map: YearMap
    let width: CGFloat
    let finger: Finger

    var body: some View {
        if let key {
            let mood = map.days.first { $0.day == key }?.mood
            HStack(spacing: 8) {
                if let mood {
                    Text(mood.letter)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(mood.inkOnBloom(in: palette))
                        .frame(width: 22, height: 22)
                        .background(mood.bloom(in: palette), in: Circle())
                }
                Text(DayKey.glance(for: key))
                    .font(.subheadline.weight(.semibold))
                if mood == nil {
                    Text("No mood").font(.subheadline).foregroundStyle(Color.quiet)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 40)
            .modifier(ScrubPaper())
            .fixedSize()
            // Its middle 64 points above the finger, so the finger never covers it. Placed by
            // `position` in the grid's own space, the space the finger is measured in. (Alignment
            // guides placed it at the top of the screen: seen in the held-preview screenshot.)
            // Kept 90 points in from the grid's sides, so at the first and last columns the whole
            // label stays on the screen.
            .position(x: min(max(finger.at.x, 90), max(90, width - 90)), y: finger.at.y - 64)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .transition(.opacity)
        }
    }
}

/// What the preview is written on: glass, or in Pages a sheet of paper with an ink edge.
private struct ScrubPaper: ViewModifier {
    @Environment(\.pages) private var pages

    func body(content: Content) -> some View {
        if pages {
            content
                .background(Color.sheet, in: Capsule())
                .overlay { Capsule().strokeBorder(Color(.label), lineWidth: 1.5) }
        } else {
            content.glass(in: Capsule())
        }
    }
}

#if DEBUG
/// How many times the months' drawings ran, for `-KairoProbe`: a drag should redraw only the months
/// it changes, not every month on every frame.
enum MonthDraws {
    nonisolated(unsafe) static var count = 0
}
#endif

/// One month, drawn in a single pass. A tap finds its day from where it landed.
struct MonthMap: View, Equatable {
    @Environment(\.moodPalette) private var palette
    @Environment(\.kairoTwo) private var shaped
    @Environment(\.pages) private var pages
    let year: Int
    let shape: MonthShape
    let days: [DayMood]
    let today: String
    let picked: String?
    /// The day under a press-and-drag, ringed like the picked one.
    var looking: String? = nil
    /// Told where the days are drawn, in the year grid's space, for press-and-drag.
    var drawn: ((CGRect) -> Void)? = nil
    /// Where the month is drawn, which sets how big its days and letters are.
    var size = Size.year
    /// Pages in ink: a dot's size is how good the day was.
    var ink = false
    let pick: (String) -> Void

    /// The system setting for people who cannot tell the colors apart: each cell then says its grade.
    @Environment(\.accessibilityDifferentiateWithoutColor) private var withoutColor
    @Environment(\.dynamicTypeSize) private var textSize

    enum Size {
        /// One of twelve, with its name over it.
        case year
        /// Under Today's editor, in a section that already names the month.
        case today
        /// The Month view: across the screen, under a title that names it.
        case month
    }

    private var named: Bool { size == .year }
    static let smallGap: CGFloat = 3
    private var gap: CGFloat {
        switch size {
        case .year: return MonthMap.smallGap
        case .today: return 5
        case .month: return 8
        }
    }
    private var weekdaySize: CGFloat {
        switch size {
        case .year: return 8
        case .today: return 10
        case .month: return 12
        }
    }
    /// Sunday first, as the core lays the weeks out.
    private static let weekdays = ["S", "M", "T", "W", "T", "F", "S"]

    private var name: String {
        DayKey.monthName(Int(shape.month))
    }

    private var isThisMonth: Bool {
        DayKey.year(of: today) == year && DayKey.month(of: today) == Int(shape.month)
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
        VStack(alignment: .leading, spacing: size == .month ? 12 : (named ? 7 : 4)) {
            Text(DayKey.monthShort(Int(shape.month)).quiet(shaped))
                // This month reads first, in full ink and bold.
                .font(.caption.weight(isThisMonth ? .bold : .semibold))
                .foregroundStyle(isThisMonth ? AnyShapeStyle(.primary) : AnyShapeStyle(Color.quiet))
                .opacity(named ? 1 : 0)
                .frame(height: named ? nil : 0)
                .accessibilityAddTraits(.isHeader)
                .accessibilityLabel("\(name) \(String(year))")
                .accessibilityValue("\(days.count) of \(shape.days) days have a mood")
            // In Pages a year is dots alone.
            if !textSize.isAccessibilitySize, !(pages && named) {
                HStack(spacing: gap) {
                    ForEach(Array(MonthMap.weekdays.enumerated()), id: \.offset) { _, letter in
                        Text(letter)
                            .font(.system(size: weekdaySize, weight: .semibold))
                            .foregroundStyle(Color.quiet)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.bottom, named ? -4 : 2)
                // Over the first page's middle, which leaves room beside it for the ones under it.
                .offset(x: pages && size == .month ? -3.5 : 0)
                .accessibilityHidden(true)
            }
            GeometryReader { space in
                let cell = (space.size.width - gap * 6) / 7
                Canvas { context, _ in
                    #if DEBUG
                    MonthDraws.count += 1
                    #endif
                    let moods = Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), $0.mood) })
                    let depths = pages ? Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), Int($0.pages)) }) : [:]
                    for day in 1...Int(shape.days) {
                        let cellRect = frame(of: day, cell: cell)
                        let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                        // Today and the picked day wear a ring. It is drawn inside the day's own
                        // square, with the day shrunk inside it, so a day on the month's edge keeps a
                        // whole circle and the ring never touches its neighbours.
                        let ring: CGFloat? = key == picked || key == looking ? max(2, cell * 0.06) : (key == today ? max(1.5, cell * 0.045) : nil)
                        let rect = ring.map { cellRect.insetBy(dx: $0 + max(1, cell * 0.07), dy: $0 + max(1, cell * 0.07)) } ?? cellRect
                        // The first Kairo's days: a circle, in the grade's bloom.
                        // In Pages, a day is as many pages deep as it is full, where it is big enough for
                        // that to be read; a small one is a dot.
                        let shape = pages && size == .month
                        let small = pages && !shape
                        let dot = small ? inkSide(moods[day]) * rect.width : rect.width
                        let drawn = CGRect(x: rect.midX - dot / 2, y: rect.midY - dot / 2, width: dot, height: dot)
                        let depth = depths[day] ?? 0
                        let pile = Pile(in: rect)
                        let path = shape ? pile.day(page: depth > 0 ? 1 : 0) : Path(ellipseIn: drawn)
                        // The first page's middle, where the number stands.
                        let middle = shape ? CGPoint(x: pile.front.midX, y: pile.front.midY) : CGPoint(x: rect.midX, y: rect.midY)
                        if shape, let mood = moods[day], depth > 1 {
                            let color = ink ? Color.primary : mood.washColor(in: palette)
                            for below in 1..<min(depth, Pile.most) {
                                context.fill(pile.edge(below), with: .color(color.opacity(Pile.strength(below))))
                            }
                        }
                        if ink, moods[day] != nil {
                            context.fill(path, with: .color(.primary))
                        } else if let mood = moods[day] {
                            context.fill(
                                path,
                                with: .linearGradient(
                                    Gradient(stops: mood.bloomStops(in: palette)),
                                    startPoint: CGPoint(x: rect.minX, y: rect.minY),
                                    endPoint: CGPoint(x: rect.maxX, y: rect.maxY)
                                )
                            )
                            // A letter, or the day's number where a cell is big enough to read it.
                            let mark: String? = letters ? mood.letter : (cell >= 22 ? String(day) : nil)
                            if let mark {
                                let text = Text(mark)
                                    .font(.system(size: cell * (letters ? 0.46 : 0.4), weight: .bold))
                                    .foregroundStyle(mood.inkOnBloom(in: palette))
                                context.draw(text, at: middle)
                            }
                        } else {
                            if !pages {
                                context.fill(path, with: .color(.primary.opacity(key > today ? DayPaint.dayToComeOpacity : DayPaint.emptyDayOpacity)))
                            } else if cell < 22 {
                                // A day not written is a speck on the paper; one to come, a fainter one.
                                let speck = cell * 0.2
                                context.fill(Path(ellipseIn: CGRect(x: rect.midX - speck / 2, y: rect.midY - speck / 2, width: speck, height: speck)), with: .color(.primary.opacity(key > today ? 0.16 : 0.34)))
                            }
                            if cell >= 22 {
                                let text = Text(String(day))
                                    .font(.system(size: cell * 0.4, weight: .regular))
                                    .foregroundStyle(Color.primary.opacity(key > today ? 0.35 : 0.6))
                                context.draw(text, at: middle)
                            }
                        }
                        if let ring {
                            context.stroke(
                                shape && depth > 0 ? Path(roundedRect: cellRect.insetBy(dx: ring / 2, dy: ring / 2), cornerRadius: cell * 0.24) : Path(ellipseIn: cellRect.insetBy(dx: ring / 2, dy: ring / 2)),
                                with: .color(.primary.opacity(key == picked || key == looking ? 1 : 0.55)),
                                lineWidth: ring
                            )
                        }
                    }
                }
                // The colors are the meaning, so Smart Invert leaves them.
                .accessibilityIgnoresInvertColors()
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
                                    .accessibilityValue(shaped ? KairoTwo.spoken(moments: days.first { Int($0.dayOfMonth) == day }?.moments ?? 0) : "")
                                    .accessibilityAddTraits(key == picked ? [.isButton, .isSelected] : .isButton)
                                    .accessibilityAction { pick(key) }
                                    .position(x: rect.midX, y: rect.midY)
                            }
                        }
                    }
                }
            }
            .aspectRatio(7.0 / CGFloat(rows), contentMode: .fit)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(YearView.grid)) } action: { drawn?($0) }
        }
        .accessibilityElement(children: .contain)
    }

    /// How much of its cell a small dot takes: nine tenths in color, and in ink more for a better day.
    private func inkSide(_ mood: MoodGrade?) -> CGFloat {
        guard ink, let mood else { return 0.88 }
        switch mood {
        case .aPlus: return 0.94
        case .a: return 0.8
        case .b: return 0.66
        case .c: return 0.52
        case .d: return 0.38
        case .f: return 0.25
        }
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

    /// Two months draw the same picture when what they draw matches. `drawn` and `pick` do the same
    /// work every time, so they are left out; with them in, no two months would ever match and every
    /// month would redraw whenever the year screen did.
    nonisolated static func == (a: MonthMap, b: MonthMap) -> Bool {
        a.year == b.year && a.shape == b.shape && a.days == b.days && a.today == b.today
            && a.picked == b.picked && a.looking == b.looking && a.size == b.size && a.ink == b.ink
    }

    private func frame(of day: Int, cell: CGFloat) -> CGRect {
        let slot = Int(shape.firstWeekday) + day - 1
        let step = cell + gap
        return CGRect(x: CGFloat(slot % 7) * step, y: CGFloat(slot / 7) * step, width: cell, height: cell)
    }

    private func day(at point: CGPoint, cell: CGFloat) -> Int? {
        MonthMap.day(at: point, step: cell + gap, shape: shape)
    }

    /// The day of `shape` at a point of its drawing `width` wide, the days `gap` apart.
    static func day(at point: CGPoint, width: CGFloat, gap: CGFloat, shape: MonthShape) -> Int? {
        day(at: point, step: (width - gap * 6) / 7 + gap, shape: shape)
    }

    private static func day(at point: CGPoint, step: CGFloat, shape: MonthShape) -> Int? {
        guard step > 0, point.x >= 0, point.y >= 0 else { return nil }
        let slot = Int(point.y / step) * 7 + min(Int(point.x / step), 6)
        let day = slot - Int(shape.firstWeekday) + 1
        return (1...Int(shape.days)).contains(day) ? day : nil
    }
}

/// The six grades and their colors, best first.
private struct Legend: View {
    @Environment(\.moodPalette) private var palette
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
        .accessibilityLabel("Colors: " + MoodGrade.all.map { "\($0.letter == "A+" ? "A plus" : $0.letter) \($0.colorName(in: palette))" }.joined(separator: ", "))
    }

    private func keys(_ grades: [MoodGrade]) -> some View {
        ForEach(grades, id: \.self) { grade in
            HStack(spacing: 5) {
                Circle()
                    .fill(grade.bloom(in: palette))
                    .frame(width: swatch, height: swatch)
                Text(grade.letter)
                    .font(.caption)
                    .foregroundStyle(Color.quiet)
            }
        }
    }
}

/// This month's map under Today's editor: the day just graded takes its place in the month.
struct ThisMonth: View {
    @Environment(Timeline.self) private var timeline

    var body: some View {
        let year = DayKey.year(of: timeline.today)
        let month = DayKey.month(of: timeline.today)
        if let map = timeline.yearMaps[year], let shape = map.months.first(where: { Int($0.month) == month }) {
            MonthMap(
                year: year,
                shape: shape,
                days: map.days.filter { Int($0.month) == month },
                today: timeline.today,
                picked: nil,
                size: .today
            ) { key in
                if key != timeline.today { timeline.pickedDay = key }
            }
            .frame(maxWidth: 260)
            .notesShown("this-month")
        }
    }
}

/// One week, Sunday first: each day's mood and the start of its note. A tap opens the day.
struct WeekList: View {
    @Environment(Timeline.self) private var timeline

    var body: some View {
        List(timeline.week, id: \.day) { day in
            let toCome = day.day > timeline.today
            Button { timeline.pickedDay = day.day } label: {
                HStack(alignment: .center, spacing: 12) {
                    MoodBadge(mood: day.entry?.mood, depth: timeline.pages(on: day.day) ?? 0)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(DayKey.weekdayAndDay(for: day.day))
                            .font(.subheadline.weight(day.day == timeline.today ? .bold : .semibold))
                            .foregroundStyle(.primary)
                        if let note = day.entry?.note, !note.isEmpty {
                            Text(note)
                                .font(.subheadline)
                                .foregroundStyle(Color.quiet)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .listRowInsets(EdgeInsets(top: 5, leading: Page.margin, bottom: 5, trailing: Page.margin))
            .modifier(PaperRow())
            .alignmentGuide(.listRowSeparatorLeading) { dimensions in dimensions[.leading] + 38 }
            // No line above the first day: the list starts under the bar, not under a rule.
            .listSectionSeparator(.hidden, edges: .top)
            .disabled(toCome)
            // Not yet a day to open, and still read at 4.5 to 1.
            .opacity(toCome ? 0.62 : 1)
            .notesShown("week")
            .accessibilityLabel(spoken(day))
            .accessibilityAddTraits(day.day == timeline.pickedDay ? [.isSelected] : [])
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, Page.target)
        .contentMargins(.top, 0, for: .scrollContent)
    }

    private func spoken(_ day: WeekDay) -> String {
        let held = day.entry.map { "mood \($0.mood.letter), \($0.mood.meaning)" } ?? "no mood"
        return "\(DayKey.title(for: day.day)), \(held)\(day.day == timeline.today ? ", today" : "")"
    }
}

/// Where to look, as one choice: the year, a month or a week, and the journal where there are no tabs.
struct PlacePicker: View {
    @Environment(Timeline.self) private var timeline
    let pane: Binding<RootView.LeftPane>?

    /// A calendar view, or the journal, as one choice.
    private enum Place: Hashable {
        case calendar(Span), journal
    }

    private var place: Binding<Place> {
        Binding(
            get: { pane?.wrappedValue == .journal ? .journal : .calendar(timeline.span) },
            set: { chosen in
                switch chosen {
                case .calendar(let span):
                    pane?.wrappedValue = .year
                    timeline.show(span)
                case .journal:
                    pane?.wrappedValue = .journal
                }
            }
        )
    }

    var body: some View {
        Picker("Show", selection: place) {
            Label("Year", systemImage: "square.grid.3x3").tag(Place.calendar(.year))
            Label("Month", systemImage: "calendar").tag(Place.calendar(.month))
            Label("Week", systemImage: "list.bullet").tag(Place.calendar(.week))
            if pane != nil {
                Label("Journal", systemImage: "book").tag(Place.journal)
            }
        }
    }
}

/// The title as the menu of where to look: Year, Month and Week, the journal too where there are
/// no tabs (`pane`), then whatever else the screen can do.
struct PlaceMenu<More: View>: ViewModifier {
    let pane: Binding<RootView.LeftPane>?
    @ViewBuilder let more: () -> More

    func body(content: Content) -> some View {
        content.toolbarTitleMenu {
            PlacePicker(pane: pane)
            more()
        }
    }
}

/// The average of the span chosen, and how to say it. A value, not a view, so whatever draws an
/// average can ask it.
@MainActor
struct SpanAverage {
    let timeline: Timeline
    let map: YearMap

    var showing: (name: String, average: Average?) {
        switch timeline.averageSpan {
        case .year:
            return (String(map.year), map.average)
        case .month:
            let number = DayKey.month(of: timeline.calendarDay)
            return (DayKey.monthName(number), map.months.first { Int($0.month) == number }?.average)
        case .week:
            let name = timeline.calendarDay == timeline.today ? "This week" : "Week of \(DayKey.short(for: timeline.calendarDay))"
            return (name, timeline.weekAverage)
        }
    }

    /// The span a tap goes to.
    var next: Span {
        switch timeline.averageSpan {
        case .year: return .month
        case .month: return .week
        case .week: return .year
        }
    }

    var spoken: String {
        let (name, average) = showing
        return average.map { "\(name) average, \($0.percent) percent, nearest \($0.grade.letter)\(spokenChange)" } ?? "\(name) average, no moods yet"
    }

    /// Points up or down from the span before, when both have a mood.
    var change: Int32? { timeline.averageChanges[timeline.averageSpan] }

    /// "2025", "last month" or "last week", for VoiceOver.
    var before: String {
        switch timeline.averageSpan {
        case .year: return String(map.year - 1)
        case .month: return "last month"
        case .week: return "last week"
        }
    }

    private var spokenChange: String {
        guard let change else { return "" }
        if change == 0 { return ", the same as \(before)" }
        return ", \(change > 0 ? "up" : "down") \(abs(change)) from \(before)"
    }
}

/// "2026 average 80% B", under the color key: A+ counts 100 %, each grade ten less, F 50 %. A tap
/// moves it to the month's average, then the week's, then back to the year's, in place. The core
/// works each one out.
struct AverageLine: View {
    @Environment(\.moodPalette) private var palette
    @Environment(Timeline.self) private var timeline
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @ScaledMetric(relativeTo: .caption2) private var badge: CGFloat = 20
    let map: YearMap

    var body: some View {
        let shown = SpanAverage(timeline: timeline, map: map)
        let (name, average) = shown.showing
        Button {
            if lessMotion {
                timeline.averageSpan = shown.next
            } else {
                withAnimation(Motion.select) { timeline.averageSpan = shown.next }
            }
        } label: {
            // One line when it fits. When large text would wrap it, the name goes above the
            // number, so neither is cut or overlapped.
            ViewThatFits(in: .horizontal) {
                row(name, average, shown, stacked: false)
                row(name, average, shown, stacked: true)
            }
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: timeline.averageSpan)
        .accessibilityLabel(shown.spoken)
        .accessibilityHint("Shows the year's, the month's or the week's average")
    }

    /// A row: the span's name on the leading side, its average and grade on the trailing side.
    private func row(_ name: String, _ average: Average?, _ shown: SpanAverage, stacked: Bool) -> some View {
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Text("\(name) Average")
                .foregroundStyle(.primary)
                .fixedSize(horizontal: !stacked, vertical: false)
                .contentTransition(.opacity)
            if !stacked { Spacer(minLength: 8) }
            if let average {
                HStack(spacing: 6) {
                    Text("\(average.percent)%")
                        .monospacedDigit()
                        .foregroundStyle(Color.quiet)
                        .contentTransition(.numericText())
                    Text(average.grade.letter)
                        .font(.caption2.weight(.bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .foregroundStyle(average.grade.inkOnBloom(in: palette))
                        .frame(width: badge, height: badge)
                        .background(average.grade.bloom(in: palette), in: Circle())
                    if let change = shown.change {
                        Text(change == 0 ? "same as \(shown.before)" : "\(change > 0 ? "▲" : "▼") \(abs(change))")
                            .font(.footnote)
                            .monospacedDigit()
                            .foregroundStyle(Color.quiet)
                            .fixedSize()
                            .contentTransition(.numericText())
                            .accessibilityHidden(true)
                    }
                }
            } else {
                Text("No moods yet").foregroundStyle(Color.quiet)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, stacked ? 10 : 0)
        .frame(maxWidth: .infinity, minHeight: Page.target, alignment: .leading)
        .contentShape(Rectangle())
    }
}

extension YearMap: Identifiable {
    public var id: Int32 { year }
}

/// Rows on one rounded surface, as an inset grouped section is set, for a page that is not a list.
struct RowGroup<Content: View>: View {
    @Environment(\.kairoTwo) private var two
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: 0) { content() }
            .font(.subheadline)
            .background(two ? Color.sheet : Color.veil, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}
