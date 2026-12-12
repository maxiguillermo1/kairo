import SwiftUI

/// The whole app, laid out for the space it has.
///
/// Compact width (an iPhone, or the iPhone Duo's outer screen): three tabs. Regular width (the Duo
/// opened, an iPad): the year or the journal on one half and the day on the other, so picking a day
/// never covers the year. The switch is the size class the system reports, which is what Apple asks
/// of an app on the Duo, and not a width in points: a width would have to guess each screen.
/// What is open lives in `Timeline`, so it is the same on either side of a fold.
struct RootView: View {
    @EnvironmentObject private var timeline: Timeline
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
            if widthClass == .regular {
                wide
            } else {
                narrow
            }
        }
        .showsProblems()
        .onAppear { LaunchLog.todayDrawn() }
        .sheet(isPresented: $settingsShown) { SettingsView() }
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
                    VStack(alignment: .leading, spacing: 32) {
                        DayEditor(day: timeline.today)
                            // A new day is a new editor: the old one saves its note as it goes.
                            .id(timeline.today)
                        ThisMonth()
                    }
                    .padding()
                }
                .navigationTitle("Today")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { settingsButton }
                }
            }
            .tabItem { TabLabel("Today", symbol: "sun.max") }
            .tag(Tab.today)

            NavigationStack {
                YearView()
                    .navigationTitle(String(timeline.shownYear))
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
                ScrollView { DayEditor(day: picked.key).padding() }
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
                        YearView()
                            .navigationTitle(String(timeline.shownYear))
                    }
                }
                .toolbar {
                    // Everything the tabs offer is here too: the journal is not lost when the Duo opens.
                    ToolbarItem(placement: .topBarLeading) {
                        Picker("Show", selection: $leftPane) {
                            Text("Year").tag(LeftPane.year)
                            Text("Journal").tag(LeftPane.journal)
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 180)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            Divider()
            // A navigation stack with its bar hidden: the note's keyboard bar needs one above it.
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(shownDay == timeline.today ? "Today" : DayKey.short(for: shownDay))
                                .font(.largeTitle.weight(.bold))
                                .accessibilityAddTraits(.isHeader)
                            Spacer()
                            if shownDay != timeline.today {
                                Button("Today") { timeline.pickedDay = nil }
                                    .frame(minHeight: 44)
                                    .accessibilityLabel("Back to today")
                            }
                            settingsButton
                        }
                        DayEditor(day: shownDay)
                            // Another day is another editor: the one being left saves its note as it
                            // goes, and nothing typed for one day lands on the next.
                            .id(shownDay)
                    }
                    .frame(maxWidth: 560, alignment: .leading)
                    .padding(24)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .toolbar(.hidden, for: .navigationBar)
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
