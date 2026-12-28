import SwiftUI

/// The whole app, laid out for the space it has.
///
/// Compact width (an iPhone, or the iPhone Duo's outer screen): three tabs. Regular width (the Duo
/// opened, an iPad): the year or the journal on one half and the day on the other, so picking a day
/// never covers the year. The switch is the size class the system reports, which is what Apple asks
/// of an app on the Duo, and not a width in points: a width would have to guess each screen.
/// What is open lives in `Timeline`, so it is the same on either side of a fold.
struct RootView: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.kairoTwo) private var two
    @Environment(\.pages) private var pages
    @State private var tab = RootView.firstTab
    @State private var leftPane = RootView.firstTab == .journal ? LeftPane.journal : LeftPane.year
    @State private var settingsShown = false
    @State private var bookmark = Bookmark()
    @State private var welcoming = WelcomeView.due
    @Environment(EveningReminder.self) private var evening
    @Environment(\.accessibilityReduceMotion) private var lessMotion

    enum Tab: Hashable {
        case today, year, journal
    }

    /// What the wide layout shows beside the day.
    enum LeftPane: Hashable {
        case year, journal
    }

    /// Today, unless a Debug build was launched with `-KairoTab year` or `journal` for a screenshot.
    private static var firstTab: Tab {
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "KairoTab") {
        case "year": return .year
        case "journal": return .journal
        default: return .today
        }
        #else
        return .today
        #endif
    }

    var body: some View {
        Group {
            if timeline.cannotOpen {
                ContentUnavailableView {
                    Label("Kairo can't open your days", systemImage: "externaldrive.badge.exclamationmark")
                } description: {
                    Text("They are still on this iPhone. Close Kairo fully, by swiping it away in the app switcher, and open it again.")
                }
            } else if welcoming {
                WelcomeView {
                    WelcomeView.seen()
                    withAnimation(Motion.unless(lessMotion, Motion.settle)) { welcoming = false }
                }
                .transition(.opacity)
                .notesShown("welcome")
            } else if widthClass == .regular {
                wide
            } else {
                narrow.onAppear { wasNarrow = true }
            }
        }
        .showsProblems()
        .onChange(of: widthClass) { _, now in fold(to: now) }
        .onAppear { LaunchLog.firstScreen() }
        .sheet(isPresented: $settingsShown) { SettingsView().notesShown("settings") }
        // Opened from the calendar, and shown here so a fold does not close them.
        .sheet(item: $bookmark.sharing) { ShareYearSheet(map: $0, today: timeline.today).notesShown("share") }
        .sheet(item: $bookmark.reading) { map in
            YourYear(map: map)
                .notesShown("yourYear")
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .modifier(PaperSheet(on: pages))
        }
        // The evening question opens the day it asked about, which by the next morning is yesterday.
        .onChange(of: evening.tapped, initial: true) { _, day in
            guard let day else { return }
            evening.tapped = nil
            settingsShown = false
            tab = .today
            timeline.pickedDay = day == DayKey.key(for: Clock.now) ? nil : day
        }
        .onChange(of: timeline.emptied) { _, _ in bookmark.forgetWords() }
        .environment(bookmark)
        #if DEBUG
        // A screenshot of Settings: a Debug build launched with `-KairoOpen settings`.
        .task {
            switch UserDefaults.standard.string(forKey: "KairoOpen") {
            case "settings": settingsShown = true
            // A day opened over the year or the journal: this month's third, always past or today
            // from the third on.
            case "day": timeline.pickedDay = String(timeline.today.prefix(8)) + "03"
            // `-KairoOpen 2026-06-17`: that day.
            case let key? where DayKey.date(for: key) != nil: timeline.pickedDay = key
            default: break
            }
        }
        #endif
    }

    private var settingsButton: some View {
        Button { settingsShown = true } label: {
            Label("Settings", systemImage: "gearshape")
                .labelStyle(.iconOnly)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Settings")
    }

    private var narrow: some View {
        Group {
            if pages { pagesTabs } else { systemTabs }
        }
        .sheet(item: pickedDaySheet) { picked in
            NavigationStack {
                // No title: the day's own header says its date.
                if pages {
                    DayEditor(day: picked.key, onSheet: true, close: { timeline.pickedDay = nil })
                        .toolbar(.hidden, for: .navigationBar)
                } else {
                    DayEditor(day: picked.key, onSheet: true)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { timeline.pickedDay = nil }
                            }
                        }
                }
            }
            .presentationDetents([.medium, .large])
            .modifier(PaperSheet(on: pages))
            .showsProblems()
        }
    }

    /// Pages: the same three places with no system bar, and their names over them, or in the closed
    /// Duo's side column.
    private var pagesTabs: some View {
        GeometryReader { proxy in
            let spread = Spread(proxy)
            TabView(selection: $tab) {
                NavigationStack {
                    DayEditor(day: timeline.today, openSettings: { settingsShown = true }) { PagesMonth() }
                        .id(timeline.today)
                        .toolbar(.hidden, for: .navigationBar)
                }
                .toolbar(.hidden, for: .tabBar)
                .tag(Tab.today)
                NavigationStack { YearView().toolbar(.hidden, for: .navigationBar) }
                    .toolbar(.hidden, for: .tabBar)
                    .tag(Tab.year)
                NavigationStack {
                    PagesJournal { BigTitle(text: "journal").accessibilityAddTraits(.isHeader) }
                        .toolbar(.hidden, for: .navigationBar)
                }
                .toolbar(.hidden, for: .tabBar)
                .tag(Tab.journal)
            }
            .environment(\.pageRoom, PageRoom(foot: spread.column == nil ? Sheet.foot : Space.xl, head: spread.head, tight: spread.short))
            .overlay(alignment: .bottom) {
                // Under the keyboard, not on top of it.
                if spread.column == nil {
                    VStack { Spacer(); PillTabs(tab: $tab) }.ignoresSafeArea(.keyboard)
                }
            }
            .overlay { inColumn(spread) { PillTabs(tab: $tab, column: spread.columnWidth) } }
        }
        .background { Color.paper.ignoresSafeArea() }
    }

    /// Something at the foot of the clock's column, outside the page and clear of the home bar.
    @ViewBuilder
    private func inColumn(_ spread: Spread, @ViewBuilder _ content: () -> some View) -> some View {
        if let edge = spread.column {
            content()
                .frame(width: spread.columnWidth)
                .offset(x: edge == .trailing ? spread.columnWidth : -spread.columnWidth)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: edge == .trailing ? .bottomTrailing : .bottomLeading)
                .ignoresSafeArea(.keyboard)
        }
    }

    private var systemTabs: some View {
        TabView(selection: Binding(get: { tab }, set: { chosen in
            TabTiming.began()
            tab = chosen
        })) {
            NavigationStack {
                DayEditor(day: timeline.today) {
                    Section {
                        ThisMonth()
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, Space.xs)
                    } header: {
                        SectionTitle(DayKey.monthName(DayKey.month(of: timeline.today)))
                    }
                }
                // A new day is a new editor: the old one saves its note as it goes.
                .id(timeline.today)
                .navigationTitle("Today".quiet(two))
                // A small title over a compact page (Maxi, 2026-12-18).
                // Kairo 2 opens a tab under a large title, which folds into the bar as the page scrolls.
                .navigationBarTitleDisplayMode(two ? .large : .inline)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        AppearanceToggle()
                        settingsButton
                    }
                }
            }
            .onAppear { TabTiming.shown() }
            .tabItem { TabLabel("Today", symbol: "sun.max") }
            .tag(Tab.today)

            NavigationStack {
                YearView()
            }
            .onAppear { TabTiming.shown() }
            .tabItem { TabLabel("Year", symbol: "square.grid.3x3") }
            .tag(Tab.year)

            NavigationStack {
                JournalView()
                    .navigationTitle("Journal".quiet(two))
                    // Kairo 2 opens a tab under a large title, which folds into the bar as the page scrolls.
                    .navigationBarTitleDisplayMode(two ? .large : .inline)
            }
            .onAppear { TabTiming.shown() }
            .tabItem { TabLabel("Journal", symbol: "book") }
            .tag(Tab.journal)
        }
    }

    /// Closed just before, so the calendar opens like a cover (Pages).
    @State private var wasNarrow = false

    /// Folding and unfolding keep the person's place. Opened, the calendar shows for Today and for
    /// Year alike, so which of the two it was is not asked of the calendar: `tab` still knows. It
    /// changes only for what was done while open: another page turned to, a day picked, or today
    /// being written on, which is on Today.
    private func fold(to width: UserInterfaceSizeClass?) {
        bookmark.fold(opening: width == .regular)
        guard pages else { return }
        if width == .regular {
            leftPane = tab == .journal ? .journal : .year
        } else if leftPane == .journal {
            tab = .journal
        } else if timeline.pickedDay != nil {
            tab = .year
        } else if bookmark.writingDay == timeline.today {
            tab = .today
        } else if tab == .journal {
            tab = .year
        }
    }

    /// Two equal halves, so the line between them is the middle of the screen, where the Duo folds.
    @ViewBuilder
    private var wide: some View {
        if pages { pagesWide } else { systemWide }
    }

    /// Pages on the opened Duo: the calendar or the journal on one page, the day on the other, and
    /// nothing across the fold between them.
    private var pagesWide: some View {
        GeometryReader { proxy in
            let spread = Spread(proxy)
            // One layout that changes, so turning the phone keeps both pages and what is being typed.
            let layout = spread.stacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
            layout {
                NavigationStack {
                    Group {
                        if leftPane == .journal {
                            PagesJournal {
                                Menu { PlacePicker(pane: $leftPane) } label: { BigTitle(text: "journal", opens: true) }
                            }
                        } else {
                            YearView(pane: $leftPane)
                        }
                    }
                    .toolbar(.hidden, for: .navigationBar)
                }
                .environment(\.pageRoom, PageRoom(foot: Space.xl, head: spread.head, months: spread.stacked ? 6 : 4, tight: spread.stacked, paired: true))
                .modifier(OpensLikeACover(unfolding: wasNarrow, across: spread.stacked))
                .frame(width: spread.stacked ? nil : spread.first, height: spread.stacked ? spread.first : nil)
                .opacity(spread.writing ? 0 : 1)
                .accessibilityHidden(spread.writing)
                .clipped()
                Color.hairline
                    .frame(width: spread.stacked ? nil : 1, height: spread.stacked ? 1 : nil)
                    .frame(width: spread.stacked ? nil : spread.gap, height: spread.stacked ? spread.gap : nil)
                    .accessibilityHidden(true)
                NavigationStack {
                    DayEditor(
                        day: shownDay,
                        // Beside the clock when there is a column for them, or in the day's header.
                        openSettings: spread.column == nil ? { settingsShown = true } : nil,
                        backToToday: shownDay == timeline.today ? nil : { timeline.pickedDay = nil }
                    )
                    .id(shownDay)
                    .toolbar(.hidden, for: .navigationBar)
                }
                .environment(\.pageRoom, PageRoom(foot: Space.xl, head: spread.stacked ? 0 : spread.head, paired: true))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .overlay {
                inColumn(spread) {
                    VStack(spacing: Space.s) {
                        RoundAppearance()
                        RoundButton(symbol: "equal", label: "Settings") { settingsShown = true }
                    }
                }
            }
        }
        .background { Color.paper.ignoresSafeArea() }
    }

    private var systemWide: some View {
        HStack(spacing: 0) {
            NavigationStack {
                Group {
                    if leftPane == .journal {
                        JournalView()
                            .navigationTitle("Journal".quiet(two))
                            .navigationBarTitleDisplayMode(.inline)
                            .modifier(PlaceMenu(pane: $leftPane) { EmptyView() })
                    } else {
                        YearView(pane: $leftPane)
                    }
                }
                // Everything the tabs offer is in the title's menu: nothing is lost when the Duo opens.
                .sensoryFeedback(.selection, trigger: leftPane)
            }
            .frame(maxWidth: .infinity)
            Divider()
            // The day's bar holds its buttons, so on the iPhone Duo the system sets them in the side
            // column with the clock and Wi-Fi, as it does other apps' bar buttons.
            NavigationStack {
                DayEditor(day: shownDay)
                    // Another day is another editor: the one being left saves its note as it goes,
                    // and nothing typed for one day lands on the next.
                    .id(shownDay)
                    .navigationTitle((shownDay == timeline.today ? "Today" : DayKey.short(for: shownDay)).quiet(two))
                    .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if shownDay != timeline.today {
                            Button("Today") { timeline.pickedDay = nil }
                                .accessibilityLabel("Back to today")
                        }
                        AppearanceToggle()
                        settingsButton
                    }
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    /// The day the wide layout's editor shows: the one picked, or today.
    private var shownDay: String {
        timeline.pickedDay ?? timeline.today
    }

    private var pickedDaySheet: Binding<PickedDay?> {
        Binding(
            get: { timeline.pickedDay.map(PickedDay.init(key:)) },
            set: { timeline.pickedDay = $0?.key }
        )
    }
}

/// A tab's name and its symbol in outline. The system would fill the symbol, and three solid
/// shapes in a row are the heaviest thing on the screen.
private struct TabLabel: View {
    @Environment(\.kairoTwo) private var two
    let name: String
    let symbol: String

    init(_ name: String, symbol: String) {
        self.name = name
        self.symbol = symbol
    }

    var body: some View {
        Label(name.quiet(two), systemImage: symbol)
            .environment(\.symbolVariants, .none)
    }
}

struct PickedDay: Identifiable {
    let key: String
    var id: String { key }
}
