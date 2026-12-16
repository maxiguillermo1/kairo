import SwiftUI

/// The calendar: the whole year in color, one month, or one week. The title is a menu that
/// switches between them; the arrows move by the one showing. The year is the product.
struct YearView: View {
    @Environment(Timeline.self) private var timeline
    /// The title opens the Year, Month and Week menu. Off in the open Duo, where holding the
    /// switch beside Journal does it.
    var titleMenu = true

    var body: some View {
        Group {
            switch timeline.span {
            case .year: year
            case .month: month
            case .week: WeekList()
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .modifier(SpanTitleMenu(on: titleMenu))
        .toolbar {
            if timeline.span == .year, let map = timeline.yearMaps[timeline.shownYear] {
                ToolbarItem(placement: .topBarLeading) {
                    Button { sharing = map } label: {
                        Label("Share Year", systemImage: "square.and.arrow.up")
                    }
                }
            }
            if Look.now != .glass {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { step(-1) } label: {
                        Label("Previous \(spanWord)", systemImage: "chevron.left")
                    }
                    .accessibilityValue(title)
                    Button { step(1) } label: {
                        Label("Next \(spanWord)", systemImage: "chevron.right")
                    }
                    .accessibilityValue(title)
                    .disabled(timeline.calendarAtToday)
                }
            }
        }
        // The glass look: the year's arrows float over the bottom of the year, in reach of a thumb.
        .safeAreaInset(edge: .bottom) {
            if Look.now == .glass {
                FloatingStepper(title: title, spanWord: spanWord, atToday: timeline.calendarAtToday) { step($0) }
                    .padding(.bottom, 8)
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
            if UserDefaults.standard.string(forKey: "KairoOpen") == "share", sharing == nil {
                sharing = timeline.yearMaps[timeline.shownYear]
            }
        }
        #endif
        .sheet(item: $sharing) { map in
            ShareYearSheet(map: map, today: timeline.today)
        }
        // A switch of span or a step is a quick cross-fade, not a slide: the place is the same.
        .animation(lessMotion ? nil : .easeInOut(duration: 0.2), value: timeline.span)
    }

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

    /// The year whose picture Share Year is showing.
    @State private var sharing: YearMap?
    /// Press and drag across the year: the day under the finger, and where the finger is. Looking
    /// only: letting go changes and opens nothing.
    @State private var scrubbed: String?
    @State private var finger: CGPoint = .zero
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
                    Group {
                    if let map = timeline.yearMaps[timeline.shownYear] {
                        let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
                        LazyVGrid(columns: YearView.columns(for: space.size.width, letters: letters), spacing: 22) {
                            ForEach(map.months, id: \.month) { month in
                                MonthMap(
                                    year: timeline.shownYear,
                                    shape: month,
                                    days: moods[Int(month.month)] ?? [],
                                    today: timeline.today,
                                    picked: timeline.pickedDay,
                                    looking: scrubbed,
                                    drawn: { monthFrames[Int(month.month)] = $0 }
                                ) { key in
                                    timeline.pickedDay = key
                                }
                                .id(Int(month.month))
                            }
                        }
                        .coordinateSpace(.named(YearView.grid))
                        .simultaneousGesture(scrub(map))
                        .overlay(alignment: .topLeading) { scrubLabel(map) }
                        .overlay(alignment: .bottomTrailing) { probe }
                        #if DEBUG
                        .task(id: monthFrames.count) {
                            if let key = YearView.heldDay, let point = center(of: key) {
                                finger = point
                                scrubbed = key
                            }
                        }
                        #endif
                        .sensoryFeedback(.selection, trigger: scrubbed) { _, now in now != nil }
                        .padding(.horizontal, Page.margin)
                        .padding(.top, 12)
                        Legend()
                            .padding(.top, 28)
                        AverageLine(map: map)
                            .padding(.top, 12)
                        if map.pattern != nil || !(timeline.insights[timeline.shownYear] ?? []).isEmpty {
                            YourYearButton(map: map)
                                .padding(.top, 6)
                        }
                        Spacer().frame(height: 32)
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
                .background { LookBackground(colors: timeline.recentColors, page: true) }
                // This year opens on this month; another year opens at January.
                .task(id: timeline.yearMaps[timeline.shownYear]?.year) {
                    guard timeline.yearMaps[timeline.shownYear] != nil, timeline.shownYear == DayKey.year(of: timeline.today) else { return }
                    scroll.scrollTo(DayKey.month(of: timeline.today), anchor: .center)
                }
            }
        }
    }

    static let grid = "yearGrid"

    /// Hold a moment, then drag: each day under the finger shows its date and mood above it.
    private func scrub(_ map: YearMap) -> some Gesture {
        LongPressGesture(minimumDuration: 0.3)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named(YearView.grid)))
            .onChanged { value in
                guard case .second(true, let drag) = value, let drag else { return }
                finger = drag.location
                if let key = day(at: drag.location), key <= timeline.today, key != scrubbed {
                    scrubbed = key
                    #if DEBUG
                    if YearView.probing { looked.append(key) }
                    #endif
                }
            }
            .onEnded { _ in scrubbed = nil }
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
            Text(looked.isEmpty ? "none" : "\(looked.count) \(looked.first!) \(looked.last!)")
                .font(.system(size: 1))
                .opacity(0.01)
                .accessibilityIdentifier("scrub-looked")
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

    @ViewBuilder
    private func scrubLabel(_ map: YearMap) -> some View {
        if let key = scrubbed {
            let mood = map.days.first { $0.day == key }?.mood
            HStack(spacing: 8) {
                if let mood {
                    Text(mood.letter)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(mood.inkOnBloom)
                        .frame(width: 22, height: 22)
                        .background(mood.bloom, in: Circle())
                }
                Text(DayKey.glance(for: key))
                    .font(.subheadline.weight(.semibold))
                if mood == nil {
                    Text("No mood").font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 40)
            .glass(in: Capsule())
            .fixedSize()
            // Above the finger, so the finger never covers it.
            .alignmentGuide(.leading) { $0.width / 2 - finger.x }
            .alignmentGuide(.top) { $0.height + 44 - finger.y }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .transition(.opacity)
        }
    }

    /// One month, its days big enough to carry their numbers.
    private var month: some View {
        ScrollView {
            let number = DayKey.month(of: timeline.calendarDay)
            if let map = timeline.yearMaps[timeline.shownYear], let shape = map.months.first(where: { Int($0.month) == number }) {
                MonthMap(
                    year: timeline.shownYear,
                    shape: shape,
                    days: map.days.filter { Int($0.month) == number },
                    today: timeline.today,
                    picked: timeline.pickedDay,
                    large: true
                ) { key in
                    timeline.pickedDay = key
                }
                .frame(maxWidth: 520)
                .padding(.horizontal, Page.margin)
                .padding(.top, 12)
                .frame(maxWidth: .infinity)
                Legend()
                    .padding(.top, 28)
                AverageLine(map: map)
                    .padding(.top, 12)
                    .padding(.bottom, 32)
            } else {
                ProgressView().padding(.top, 80)
            }
        }
    }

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
    /// The day under a press-and-drag, ringed like the picked one.
    var looking: String? = nil
    /// Told where the days are drawn, in the year grid's space, for press-and-drag.
    var drawn: ((CGRect) -> Void)? = nil
    /// The Month view: one month across the screen, more space between days, no small name.
    var large = false
    let pick: (String) -> Void

    /// The system setting for people who cannot tell the colors apart: each cell then says its grade.
    @Environment(\.accessibilityDifferentiateWithoutColor) private var withoutColor
    @Environment(\.dynamicTypeSize) private var textSize

    static let smallGap: CGFloat = 3
    private var gap: CGFloat { large ? 8 : MonthMap.smallGap }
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
        VStack(alignment: .leading, spacing: large ? 12 : 8) {
            Text(DayKey.monthShort(Int(shape.month)))
                // This month reads first, as Calendar marks it: in full ink, the others quieter.
                .font(Look.now.serif ? Font.system(.subheadline, design: .serif).weight(isThisMonth ? .bold : .regular) : Font.caption.weight(isThisMonth ? .bold : .semibold))
                .foregroundStyle(isThisMonth ? (Look.now == .native ? AnyShapeStyle(.red) : AnyShapeStyle(.primary)) : AnyShapeStyle(.secondary))
                .opacity(large ? 0 : 1)
                .frame(height: large ? 0 : nil)
                .accessibilityAddTraits(.isHeader)
                .accessibilityLabel("\(name) \(String(year))")
                .accessibilityValue("\(days.count) of \(shape.days) days have a mood")
            if !textSize.isAccessibilitySize {
                HStack(spacing: gap) {
                    ForEach(Array(MonthMap.weekdays.enumerated()), id: \.offset) { _, letter in
                        Text(letter)
                            .font(.system(size: large ? 12 : 8, weight: .medium))
                            .foregroundStyle(.tertiary)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.bottom, large ? 2 : -4)
                .accessibilityHidden(true)
            }
            GeometryReader { space in
                let cell = (space.size.width - gap * 6) / 7
                Canvas { context, _ in
                    let moods = Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), $0.mood) })
                    for day in 1...Int(shape.days) {
                        let cellRect = frame(of: day, cell: cell)
                        let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                        // Today and the picked day wear a ring. It is drawn inside the day's own
                        // square, with the day shrunk inside it, so a day on the month's edge keeps a
                        // whole circle and the ring never touches its neighbours.
                        let ring: CGFloat? = key == picked || key == looking ? max(2, cell * 0.06) : (key == today ? max(1.5, cell * 0.045) : nil)
                        let rect = ring.map { cellRect.insetBy(dx: $0 + max(1, cell * 0.07), dy: $0 + max(1, cell * 0.07)) } ?? cellRect
                        // The first Kairo's days: a circle, in the grade's bloom.
                        let path = Path(ellipseIn: rect)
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
                        if let ring {
                            context.stroke(
                                Path(ellipseIn: cellRect.insetBy(dx: ring / 2, dy: ring / 2)),
                                with: .color(key == picked || key == looking ? Color.primary : (Look.now == .native ? Color.red : Color.primary.opacity(0.55))),
                                lineWidth: ring
                            )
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
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(YearView.grid)) } action: { drawn?($0) }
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
                picked: nil
            ) { key in
                if key != timeline.today { timeline.pickedDay = key }
            }
            .frame(maxWidth: 260)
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
                    WeekBadge(mood: day.entry?.mood)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(DayKey.weekdayAndDay(for: day.day))
                            .font(.subheadline.weight(day.day == timeline.today ? .bold : .semibold))
                            .foregroundStyle(.primary)
                        if let note = day.entry?.note, !note.isEmpty {
                            Text(note)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 40)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .listRowInsets(EdgeInsets(top: 6, leading: Page.margin, bottom: 6, trailing: Page.margin))
            .alignmentGuide(.listRowSeparatorLeading) { dimensions in dimensions[.leading] + 40 }
            // No line above the first day: the list starts under the bar, not under a rule.
            .listSectionSeparator(.hidden, edges: .top)
            .disabled(toCome)
            .opacity(toCome ? 0.4 : 1)
            .accessibilityLabel(spoken(day))
            .accessibilityAddTraits(day.day == timeline.pickedDay ? [.isSelected] : [])
        }
        .listStyle(.plain)
        .contentMargins(.top, 8, for: .scrollContent)
    }

    private func spoken(_ day: WeekDay) -> String {
        let held = day.entry.map { "mood \($0.mood.letter), \($0.mood.meaning)" } ?? "no mood"
        return "\(DayKey.title(for: day.day)), \(held)\(day.day == timeline.today ? ", today" : "")"
    }
}

/// A day's mood as a bloom circle with its letter, or a faint empty circle.
private struct WeekBadge: View {
    let mood: MoodGrade?
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 28

    var body: some View {
        Group {
            if let mood {
                Text(mood.letter)
                    .font(.caption.weight(.bold))
                    .foregroundStyle(mood.inkOnBloom)
                    .frame(width: size, height: size)
                    .background(mood.bloom, in: Circle())
            } else {
                Circle()
                    .fill(Color.primary.opacity(DayPaint.emptyDayOpacity))
                    .frame(width: size, height: size)
            }
        }
        .accessibilityHidden(true)
    }
}

/// The title as a menu of Year, Month and Week, where the screen has no other way to switch.
private struct SpanTitleMenu: ViewModifier {
    @Environment(Timeline.self) private var timeline
    let on: Bool

    func body(content: Content) -> some View {
        if on {
            content.toolbarTitleMenu {
                Picker("Show", selection: Binding(get: { timeline.span }, set: { timeline.show($0) })) {
                    Label("Year", systemImage: "square.grid.3x3").tag(Span.year)
                    Label("Month", systemImage: "calendar").tag(Span.month)
                    Label("Week", systemImage: "list.bullet").tag(Span.week)
                }
            }
        } else {
            content
        }
    }
}

/// "2026 average 80% B", under the color key: A+ counts 100 %, each grade ten less, F 50 %. A tap
/// moves it to the month's average, then the week's, then back to the year's, in place. The core
/// works each one out.
struct AverageLine: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @ScaledMetric(relativeTo: .caption2) private var badge: CGFloat = 20
    let map: YearMap

    private var showing: (name: String, average: Average?) {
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

    var body: some View {
        let (name, average) = showing
        Button {
            let next: Span = switch timeline.averageSpan {
            case .year: .month
            case .month: .week
            case .week: .year
            }
            if lessMotion {
                timeline.averageSpan = next
            } else {
                withAnimation(Motion.select) { timeline.averageSpan = next }
            }
        } label: {
            // One line when it fits. When large text would wrap it, the name goes above the
            // number, so neither is cut or overlapped.
            ViewThatFits(in: .horizontal) {
                capsule(name, average, stacked: false)
                capsule(name, average, stacked: true)
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .sensoryFeedback(.selection, trigger: timeline.averageSpan)
        .accessibilityLabel(average.map { "\(name) average, \($0.percent) percent, nearest \($0.grade.letter)\(spokenChange)" } ?? "\(name) average, no moods yet")
        .accessibilityHint("Shows the year's, the month's or the week's average")
    }

    /// Points up or down from the span before, when both have a mood.
    private var change: Int32? { timeline.averageChanges[timeline.averageSpan] }

    /// "2025", "last month" or "last week", for VoiceOver.
    private var before: String {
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

    private func capsule(_ name: String, _ average: Average?, stacked: Bool) -> some View {
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        let shape = RoundedRectangle(cornerRadius: stacked ? 22 : Page.control / 2, style: .continuous)
        return layout {
            Text("\(name) average")
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: !stacked, vertical: false)
                .foregroundStyle(.secondary)
                .contentTransition(.opacity)
            if let average {
                HStack(spacing: 6) {
                    Text("\(average.percent)%")
                        .fontWeight(.semibold)
                        .monospacedDigit()
                        .fixedSize()
                        .contentTransition(.numericText())
                    Text(average.grade.letter)
                        .font(.caption2.weight(.bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .foregroundStyle(average.grade.inkOnBloom)
                        .frame(width: badge, height: badge)
                        .background(average.grade.bloom, in: Circle())
                    if let change, change != 0 {
                        Text("\(Image(systemName: change > 0 ? "arrow.up" : "arrow.down"))\(abs(change))")
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .fixedSize()
                            .contentTransition(.numericText())
                    }
                }
            } else {
                Text("No moods yet")
                    .fixedSize(horizontal: !stacked, vertical: false)
                    .foregroundStyle(.tertiary)
            }
        }
        .font(Look.now.serif ? Font.system(.footnote, design: .serif) : Font.footnote)
        .padding(.horizontal, 14)
        .padding(.vertical, stacked ? 10 : 0)
        .frame(minHeight: Look.now == .glass ? 44 : Page.control)
        .contentShape(shape)
        .modifier(AverageSurface(shape: shape, tint: average?.grade.color))
        .reach(from: Page.control)
    }
}

/// The average's surface: glass where controls are glass, none where the look keeps the page plain.
private struct AverageSurface<S: Shape>: ViewModifier {
    let shape: S
    let tint: Color?

    func body(content: Content) -> some View {
        switch Look.now {
        case .current: content.glass(in: shape)
        case .glass: content.glass(in: shape, tint: tint?.opacity(0.3))
        case .native, .signature: content
        }
    }
}

/// The glass look's year arrows: two drops of glass and the year between them, over the content.
private struct FloatingStepper: View {
    let title: String
    let spanWord: String
    let atToday: Bool
    let step: (Int) -> Void

    var body: some View {
        GlassGroup(spacing: 10) {
            HStack(spacing: 10) {
                arrow("chevron.left", "Previous \(spanWord)", by: -1)
                Text(title)
                    .font(.headline)
                    .monospacedDigit()
                    .padding(.horizontal, 22)
                    .frame(minHeight: 50)
                    .glass(in: Capsule(), interactive: false)
                    .accessibilityHidden(true)
                arrow("chevron.right", "Next \(spanWord)", by: 1)
                    .disabled(atToday)
                    .opacity(atToday ? 0.4 : 1)
            }
        }
    }

    private func arrow(_ symbol: String, _ name: String, by: Int) -> some View {
        Button { step(by) } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(width: 50, height: 50)
                .glass(in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityValue(title)
    }
}

extension YearMap: Identifiable {
    public var id: Int32 { year }
}
