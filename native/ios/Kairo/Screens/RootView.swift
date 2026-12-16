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
    @State private var tab = RootView.firstTab
    @State private var leftPane = RootView.firstTab == .journal ? LeftPane.journal : LeftPane.year
    @State private var settingsShown = false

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
            } else if widthClass == .regular {
                wide
            } else {
                narrow
            }
        }
        .showsProblems()
        .onAppear { LaunchLog.todayDrawn() }
        .sheet(isPresented: $settingsShown) { SettingsView() }
        #if DEBUG
        // A screenshot of Settings: a Debug build launched with `-KairoOpen settings`.
        .task { if UserDefaults.standard.string(forKey: "KairoOpen") == "settings" { settingsShown = true } }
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
        TabView(selection: $tab) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        DayEditor(day: timeline.today)
                            // A new day is a new editor: the old one saves its note as it goes.
                            .id(timeline.today)
                        ThisMonth()
                    }
                    .padding(.horizontal, Page.margin)
                    .padding(.top, 8)
                    .padding(.bottom, 32)
                }
                .background { TodayAura(colors: timeline.recentColors) }
                .navigationTitle("Today")
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        AppearanceToggle()
                        settingsButton
                    }
                }
            }
            .tabItem { TabLabel("Today", symbol: "sun.max") }
            .tag(Tab.today)

            NavigationStack {
                YearView()
            }
            .tabItem { TabLabel("Year", symbol: "square.grid.3x3") }
            .tag(Tab.year)

            NavigationStack {
                JournalView()
                    .navigationTitle("Journal")
            }
            .tabItem { TabLabel("Journal", symbol: "book") }
            .tag(Tab.journal)
        }
        .sheet(item: pickedDaySheet) { picked in
            NavigationStack {
                ScrollView { DayEditor(day: picked.key).padding(.horizontal, Page.margin).padding(.vertical, 16) }
                    .navigationTitle(DayKey.short(for: picked.key))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { timeline.pickedDay = nil }
                        }
                    }
            }
            .presentationDetents([.medium, .large])
            .showsProblems()
        }
    }

    /// Two equal halves, so the line between them is the middle of the screen, where the Duo folds.
    private var wide: some View {
        HStack(spacing: 0) {
            NavigationStack {
                Group {
                    if leftPane == .journal {
                        JournalView()
                            .navigationTitle("Journal")
                    } else {
                        YearView(titleMenu: false)
                    }
                }
                .toolbar {
                    // Everything the tabs offer is here too: the journal is not lost when the Duo opens.
                    ToolbarItem(placement: .topBarLeading) {
                        PaneSwitch(pane: $leftPane)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            Divider()
            // The day's bar holds its buttons, so on the iPhone Duo the system sets them in the side
            // column with the clock and Wi-Fi, as it does other apps' bar buttons.
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        Text(shownDay == timeline.today ? "Today" : DayKey.short(for: shownDay))
                            .font(Typeface.title(.largeTitle, weight: .bold))
                            .accessibilityAddTraits(.isHeader)
                        DayEditor(day: shownDay)
                            // Another day is another editor: the one being left saves its note as it
                            // goes, and nothing typed for one day lands on the next.
                            .id(shownDay)
                    }
                    .frame(maxWidth: 560, alignment: .leading)
                    .padding(24)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background { TodayAura(colors: shownDay == timeline.today ? timeline.recentColors : []) }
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
    let name: String
    let symbol: String

    init(_ name: String, symbol: String) {
        self.name = name
        self.symbol = symbol
    }

    var body: some View {
        Label(name, systemImage: symbol)
            .environment(\.symbolVariants, .none)
    }
}

struct PickedDay: Identifiable {
    let key: String
    var id: String { key }
}

/// The open Duo's switch between the calendar and the journal. A tap on the first half shows the
/// calendar; holding it opens a menu of Year, Month and Week, and the half then says which.
private struct PaneSwitch: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @Binding var pane: RootView.LeftPane
    @Namespace private var glide

    var body: some View {
        HStack(spacing: 0) {
            Menu {
                Picker("Show", selection: Binding(get: { timeline.span }, set: { span in
                    pane = .year
                    timeline.show(span)
                })) {
                    Label("Year", systemImage: "square.grid.3x3").tag(Span.year)
                    Label("Month", systemImage: "calendar").tag(Span.month)
                    Label("Week", systemImage: "list.bullet").tag(Span.week)
                }
            } label: {
                segment(spanName, chosen: pane == .year)
            } primaryAction: {
                choose(.year)
            }
            .menuIndicator(.hidden)
            .accessibilityLabel(spanName)
            .accessibilityHint("Touch and hold for Year, Month or Week")
            .accessibilityAddTraits(pane == .year ? [.isSelected] : [])

            Button { choose(.journal) } label: {
                segment("Journal", chosen: pane == .journal)
            }
            .accessibilityAddTraits(pane == .journal ? [.isSelected] : [])
        }
        .buttonStyle(.plain)
        .padding(2)
        .glass(in: Capsule(), interactive: false)
        .sensoryFeedback(.selection, trigger: pane)
        .sensoryFeedback(.selection, trigger: timeline.span)
    }

    private var spanName: String {
        switch timeline.span {
        case .year: return "Year"
        case .month: return "Month"
        case .week: return "Week"
        }
    }

    private func choose(_ next: RootView.LeftPane) {
        if lessMotion {
            pane = next
        } else {
            withAnimation(.snappy(duration: 0.25)) { pane = next }
        }
    }

    private func segment(_ name: String, chosen: Bool) -> some View {
        Text(name)
            .font(.caption.weight(chosen ? .semibold : .regular))
            .foregroundStyle(chosen ? Color.primary : Color.secondary)
            .lineLimit(1)
            // The word sets the segment's width, so "Journal" is never cut short.
            .fixedSize()
            .padding(.horizontal, 12)
            .frame(minWidth: 56, minHeight: 28)
            .background {
                if chosen {
                    Capsule()
                        .fill(Color(.systemBackground))
                        .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
                        .matchedGeometryEffect(id: "chosen", in: glide)
                }
            }
            .contentShape(Capsule())
    }
}
