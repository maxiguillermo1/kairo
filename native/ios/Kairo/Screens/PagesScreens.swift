import SwiftUI

/// The Pages look's own frame, from the Kairo 2 design study: a large light title under a small gray
/// line, round white buttons, a pill of three words for tabs, hairlines, and the moods as dots. No
/// system bar shows. Behind it are the same features, the same store and the same saving.
enum Sheet {
    static let margin: CGFloat = 28
    /// Room under a page for the pill.
    static let foot: CGFloat = 116
    /// How far a page's title sits under the clock.
    static let head: CGFloat = 12
}

extension Color {
    /// White on the paper: a round button, an open chip, the pill.
    static let card = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.14, green: 0.14, blue: 0.15, alpha: 1) : .white
    })
    static let hairline = Color.primary.opacity(0.1)
}

struct Hairline: View {
    var body: some View { Color.hairline.frame(height: 1).accessibilityHidden(true) }
}

/// A page's name, large and light.
struct BigTitle: View {
    @ScaledMetric(relativeTo: .largeTitle) private var size: CGFloat = 46
    let text: String
    /// A tap opens where else to look.
    var opens = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Text(text.lowercased())
                .font(.system(size: min(size, 72), weight: .light))
                .tracking(-1.2)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .foregroundStyle(Color(.label))
                .contentTransition(.numericText())
            if opens {
                Image(systemName: "chevron.down")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Color.quiet)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }
}

/// The top of a page: a small line, the title, and its round buttons.
struct PageHeader<Title: View, Buttons: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.pageRoom) private var room
    let eyebrow: String
    @ViewBuilder let title: () -> Title
    @ViewBuilder let buttons: () -> Buttons

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.m))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: Space.s))
        layout {
            VStack(alignment: .leading, spacing: 0) {
                Text(eyebrow.lowercased())
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                    .monospacedDigit()
                title()
            }
            Spacer(minLength: 0)
            HStack(spacing: Space.s) { buttons() }
                .padding(.bottom, 6)
        }
        // At the largest sizes it is a column, only as wide as its words, and a wide page centered it.
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, room.head)
    }
}

/// A white circle with one thin symbol.
struct RoundButton: View {
    let symbol: String
    let label: String
    /// What VoiceOver says after the name: for an arrow, what is showing.
    var value = ""
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .regular))
                .foregroundStyle(Color(.label))
                .contentTransition(.symbolEffect(.replace))
                .frame(width: Page.target, height: Page.target)
                .background(Color.card, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(label)
        .accessibilityValue(value)
    }
}

/// Light and dark, as a round button.
struct RoundAppearance: View {
    @AppStorage(Appearance.key) private var chosen = Appearance.system
    @Environment(\.colorScheme) private var showing

    var body: some View {
        let dark = showing == .dark
        RoundButton(symbol: dark ? "sun.max" : "moon", label: dark ? "Light mode" : "Dark mode") {
            chosen = dark ? .light : .dark
        }
        .sensoryFeedback(.selection, trigger: chosen)
    }
}

/// The three places, as words in a white pill; ink marks the one showing and slides to the next.
/// On the closed Duo they stand in the clock's column, one under another, as the system's own bars do
/// there, so a short screen keeps its height.
struct PillTabs: View {
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @Binding var tab: RootView.Tab
    /// The clock's column, when the tabs stand in it.
    var column: CGFloat?
    @Namespace private var ink

    var body: some View {
        if let column {
            VStack(spacing: Space.xs) { places }
                .padding(4)
                .background(Color.card, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                .dynamicTypeSize(...DynamicTypeSize.large)
                .frame(width: column)
                .modifier(AsTabs(tab: tab))
        } else {
            HStack(spacing: Space.xs) { places }
                .padding(.horizontal, 7)
                .frame(height: 52)
                .background(Color.card, in: Capsule())
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                .frame(maxWidth: .infinity)
                .padding(.bottom, Space.xs)
                .background(alignment: .bottom) { fade }
                .modifier(AsTabs(tab: tab))
        }
    }

    @ViewBuilder
    private var places: some View {
        place(.today, "today")
        place(.year, "year")
        place(.journal, "journal")
    }

    /// The page fades out above the pill and stays paper to the bottom edge, so words never run
    /// through it or show again under it.
    private var fade: some View {
        VStack(spacing: 0) {
            LinearGradient(colors: [Color.paper.opacity(0), Color.paper], startPoint: .top, endPoint: .bottom)
                .frame(height: 64)
            Color.paper.frame(height: 30)
        }
        .background(alignment: .bottom) { Color.paper.frame(height: 60).offset(y: 60) }
        .allowsHitTesting(false)
    }

    private struct AsTabs: ViewModifier {
        let tab: RootView.Tab

        func body(content: Content) -> some View {
            content
                .sensoryFeedback(.selection, trigger: tab)
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isTabBar)
                .accessibilityIdentifier("pages-tabs")
        }
    }

    private func place(_ which: RootView.Tab, _ name: String) -> some View {
        let on = tab == which
        return Button {
            withAnimation(lessMotion ? nil : .spring(duration: 0.38, bounce: 0.18)) { tab = which }
        } label: {
            Text(name)
                .font(.subheadline)
                .foregroundStyle(on ? Color(.systemBackground) : Color(.label))
                .lineLimit(1)
                .padding(.horizontal, column == nil ? 18 : 0)
                .frame(width: column.map { min($0 - 16, 68) }, height: 38)
                .background {
                    if on { Capsule().fill(Color(.label)).matchedGeometryEffect(id: "ink", in: ink) }
                }
                .frame(height: Page.target)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(name.capitalized)
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }
}

/// This month under the day: a dot a day, the moods' colors, a speck for a day not written.
struct PagesMonth: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.moodPalette) private var palette

    var body: some View {
        let today = timeline.today
        let year = DayKey.year(of: today)
        let month = DayKey.month(of: today)
        if let map = timeline.yearMaps[year], let shape = map.months.first(where: { Int($0.month) == month }) {
            let days = map.days.filter { Int($0.month) == month }
            VStack(spacing: Space.m) {
                HStack(alignment: .firstTextBaseline) {
                    Text(DayKey.monthName(month).lowercased())
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    // Nothing to count yet is not a score of none.
                    if !days.isEmpty { Text("\(days.count) of \(Int(today.suffix(2)) ?? 0) days").monospacedDigit() }
                }
                .font(.footnote)
                .foregroundStyle(Color.quiet)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                    ForEach(0..<Int(shape.firstWeekday), id: \.self) { _ in Color.clear.frame(height: 1).accessibilityHidden(true) }
                    ForEach(1...Int(shape.days), id: \.self) { day in
                        let key = DayKey.key(year: year, month: month, day: day)
                        dot(key, mood: days.first { $0.day == key }?.mood, today: today)
                    }
                }
            }
            .padding(.top, Space.xl)
            .notesShown("this-month")
        }
    }

    @ViewBuilder
    private func dot(_ key: String, mood: MoodGrade?, today: String) -> some View {
        if key > today {
            Circle().fill(Color.primary.opacity(0.18)).frame(width: 4, height: 4)
                .frame(maxWidth: .infinity, minHeight: 32)
                .accessibilityHidden(true)
        } else {
            Button { if key != today { timeline.pickedDay = key } } label: {
                Circle()
                    .fill(mood?.washColor(in: palette) ?? Color.primary.opacity(0.35))
                    .frame(width: mood == nil ? 5 : 18, height: mood == nil ? 5 : 18)
                    .accessibilityIgnoresInvertColors()
                    .overlay {
                        if key == today { Circle().stroke(Color(.label), lineWidth: 1.5).frame(width: 25, height: 25) }
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel("\(DayKey.title(for: key)), \(mood.map { "mood \($0.letter), \($0.meaning)" } ?? "no mood")\(key == today ? ", today" : "")")
        }
    }
}

/// Under the calendar: the average as a ring, in words what kind of year it is, and Your year.
struct YearFoot: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @ScaledMetric(relativeTo: .callout) private var side: CGFloat = 52
    @ScaledMetric(relativeTo: .callout) private var number: CGFloat = 17
    let map: YearMap
    /// Beside the title, on the upright Duo's upper page, which has no room for a line of its own.
    var beside = false

    var body: some View {
        let line = SpanAverage(timeline: timeline, map: map)
        let average = line.showing.average
        let reflects = map.pattern != nil || !(timeline.insights[Int(map.year)] ?? []).isEmpty
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.m))
            : AnyLayout(HStackLayout(spacing: 18))
        VStack(spacing: 18) {
            if !beside { Hairline() }
            layout {
                Button {
                    withAnimation(lessMotion ? nil : Motion.settle) { timeline.averageSpan = line.next }
                } label: {
                    HStack(spacing: 18) {
                        ring(average)
                        // Beside the title there is room for the ring alone; VoiceOver says the rest.
                        if !beside {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(kind(average)).font(.callout).foregroundStyle(Color(.label))
                                if let average {
                                    Text(under(line, average))
                                        .font(.footnote)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                            .multilineTextAlignment(.leading)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(line.spoken)
                .accessibilityHint("Shows the year's, the month's or the week's average")
                if !beside { Spacer(minLength: 0) }
                if reflects { YourYearButton(map: map) }
            }
        }
        .sensoryFeedback(.selection, trigger: timeline.averageSpan)
    }

    private func ring(_ average: Average?) -> some View {
        ZStack {
            Circle().stroke(Color.hairline, lineWidth: 4)
            Circle()
                .trim(from: 0, to: CGFloat(average?.percent ?? 0) / 100)
                .stroke(Color(.label), style: StrokeStyle(lineWidth: 4, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text(average.map { String($0.percent) } ?? "–")
                .font(.system(size: number, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(Color(.label))
                .contentTransition(.numericText())
        }
        .frame(width: side, height: side)
        .padding(2)
    }

    private var span: String {
        switch timeline.averageSpan {
        case .year: return "year"
        case .month: return "month"
        case .week: return "week"
        }
    }

    private func kind(_ average: Average?) -> String {
        guard let average else { return "no moods this \(span) yet" }
        switch average.grade {
        case .aPlus: return "a wonderful \(span)"
        case .a: return "a very good \(span)"
        case .b: return "a good \(span)"
        case .c: return "an even \(span)"
        case .d: return "a hard \(span)"
        case .f: return "a very hard \(span)"
        }
    }

    private func under(_ line: SpanAverage, _ average: Average) -> String {
        let grade = "average \(average.grade.letter)"
        guard let change = line.change else { return grade }
        if change == 0 { return "\(grade) · same as \(line.before)" }
        return "\(grade) · \(change > 0 ? "up" : "down") \(abs(change)) on \(line.before)"
    }
}

/// One day in the journal or the week: its number, its color, its words, its weekday and grade.
struct PagesDayRow: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.moodPalette) private var palette
    @ScaledMetric(relativeTo: .title3) private var numbers: CGFloat = 28
    let day: String
    let entry: DayEntry?

    var body: some View {
        let toCome = day > timeline.today
        Button { timeline.pickedDay = day } label: {
            VStack(spacing: 0) {
                Hairline()
                HStack(alignment: .firstTextBaseline, spacing: 14) {
                    Text(String(Int(day.suffix(2)) ?? 0))
                        .font(.title3.weight(.light))
                        .monospacedDigit()
                        .frame(width: numbers, alignment: .leading)
                    Circle()
                        .fill(entry?.mood.washColor(in: palette) ?? Color.primary.opacity(0.14))
                        .frame(width: 12, height: 12)
                        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                        .accessibilityIgnoresInvertColors()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(words)
                            .font(.subheadline)
                            .foregroundStyle(entry?.note.isEmpty == false ? Color(.label) : Color.quiet)
                            .multilineTextAlignment(.leading)
                            .lineLimit(3)
                        Text(under)
                            .font(.caption)
                            .foregroundStyle(Color.quiet)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 12)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(toCome)
        .opacity(toCome ? 0.62 : 1)
        .accessibilityLabel("\(DayKey.title(for: day)), \(entry.map { "mood \($0.mood.letter), \($0.mood.meaning)" } ?? "no mood")\(entry?.note.isEmpty == false ? ". \(entry!.note)" : "")")
    }

    private var words: String {
        guard let entry else { return day > timeline.today ? "still to come" : "nothing written" }
        return entry.note.isEmpty ? entry.mood.meaning.lowercased() : entry.note
    }

    private var under: String {
        let weekday = DayKey.weekdayShort(for: day).lowercased()
        return entry.map { "\(weekday) · \($0.mood.letter)" } ?? weekday
    }
}

/// A plain list on the paper: no lines, no cards, the page's own margins.
struct PagesList: ViewModifier {
    @Environment(\.pageRoom) private var room

    func body(content: Content) -> some View {
        content
            .listStyle(.plain)
            .listSectionSpacing(0)
            .environment(\.defaultMinListRowHeight, 40)
            .environment(\.defaultMinListHeaderHeight, 0)
            .scrollContentBackground(.hidden)
            .contentMargins(.top, 0, for: .scrollContent)
            .contentMargins(.bottom, room.foot, for: .scrollContent)
            .scrollIndicators(.hidden)
            .font(.callout)
    }
}

extension View {
    func pagesRow() -> some View {
        listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: Sheet.margin, bottom: 0, trailing: Sheet.margin))
    }
}

/// The journal: every day with a mood, newest first, its month named where it begins.
struct PagesJournal<Title: View>: View {
    @Environment(Timeline.self) private var timeline
    @ViewBuilder let title: () -> Title

    var body: some View {
        let entries = timeline.journal
        let year = DayKey.year(of: timeline.today)
        let count = timeline.yearMaps[year]?.days.count ?? 0
        List {
            Group {
                PageHeader(eyebrow: count == 0 ? "nothing written yet" : "\(Pages.days(count)) written in \(String(year))", title: title) { EmptyView() }
                    .padding(.bottom, Space.l)
                    .background(ScrollKeeper(spot: "journal"))
                if entries.isEmpty {
                    Text("pick a mood on today and it shows up here").foregroundStyle(Color.quiet)
                }
                ForEach(Array(entries.enumerated()), id: \.element.day) { place, entry in
                    VStack(alignment: .leading, spacing: 0) {
                        if place == 0 || entries[place - 1].day.prefix(7) != entry.day.prefix(7) {
                            Text(monthName(entry.day, this: year))
                                .font(.footnote)
                                .foregroundStyle(Color.quiet)
                                .padding(.top, place == 0 ? 0 : Space.xl)
                                .padding(.bottom, 6)
                                .accessibilityAddTraits(.isHeader)
                        }
                        PagesDayRow(day: entry.day, entry: entry).notesShown("journal")
                    }
                    .task {
                        if entry.day == timeline.journal.last?.day { await timeline.loadMoreJournal() }
                    }
                }
            }
            .pagesRow()
        }
        .modifier(PagesList())
        .background { Color.paper.ignoresSafeArea() }
    }

    private func monthName(_ day: String, this year: Int) -> String {
        (DayKey.year(of: day) == year ? DayKey.monthName(DayKey.month(of: day)) : DayKey.monthTitle(for: day)).lowercased()
    }
}

/// The week as the journal's rows, Sunday first.
struct PagesWeek<Header: View>: View {
    @Environment(Timeline.self) private var timeline
    @ViewBuilder let header: () -> Header

    var body: some View {
        List {
            Group {
                header().padding(.bottom, Space.l)
                ForEach(timeline.week, id: \.day) { PagesDayRow(day: $0.day, entry: $0.entry).notesShown("week") }
            }
            .pagesRow()
        }
        .modifier(PagesList())
    }
}

/// A sheet as a page of paper in Pages, and the system's own everywhere else.
struct PaperSheet: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        if on { content.presentationBackground(Color.paper) } else { content }
    }
}
