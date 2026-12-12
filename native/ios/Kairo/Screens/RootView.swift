import SwiftUI

/// The whole app, laid out for the space it has.
///
/// Narrow (an iPhone, or the iPhone Duo's outer screen): three tabs. Wide (the Duo opened): the year
/// on the left and the day on the right, so picking a day never covers the year. Folding or
/// unfolding only changes the width; what is open lives in `Timeline`, so nothing is lost.
struct RootView: View {
    @EnvironmentObject private var timeline: Timeline
    @State private var tab = RootView.firstTab
    @State private var settingsShown = false

    enum Tab: Hashable {
        case today, year, journal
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

    /// Wide enough for the year and a day side by side.
    static let twoPaneWidth: CGFloat = 700

    var body: some View {
        GeometryReader { space in
            Group {
                if space.size.width >= RootView.twoPaneWidth {
                    wide
                } else {
                    narrow
                }
            }
        }
        .alert("Something went wrong", isPresented: problemShown) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(timeline.problem ?? "")
        }
        .onAppear { LaunchLog.todayDrawn() }
        .sheet(isPresented: $settingsShown) { SettingsView() }
    }

    private var settingsButton: some View {
        Button { settingsShown = true } label: {
            Image(systemName: "gearshape")
        }
        .accessibilityLabel("Settings")
    }

    private var problemShown: Binding<Bool> {
        Binding(get: { timeline.problem != nil }, set: { if !$0 { timeline.problem = nil } })
    }

    private var narrow: some View {
        TabView(selection: $tab) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 32) {
                        DayEditor(day: timeline.today)
                        ThisMonth()
                    }
                    .padding()
                }
                .navigationTitle("Today")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { settingsButton }
                }
            }
            .tabItem { Label("Today", systemImage: "sun.max") }
            .tag(Tab.today)

            NavigationStack {
                YearView()
                    .navigationTitle(String(timeline.shownYear))
            }
            .tabItem { Label("Year", systemImage: "square.grid.3x3") }
            .tag(Tab.year)

            NavigationStack {
                JournalView()
                    .navigationTitle("Journal")
            }
            .tabItem { Label("Journal", systemImage: "book") }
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
        }
    }

    private var wide: some View {
        HStack(spacing: 0) {
            NavigationStack {
                YearView()
                    .navigationTitle(String(timeline.shownYear))
            }
            Divider()
            // A navigation stack with its bar hidden: the note's keyboard bar needs one above it.
            NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(timeline.pickedDay == nil ? "Today" : DayKey.short(for: timeline.pickedDay ?? ""))
                            .font(.largeTitle.weight(.bold))
                            .accessibilityAddTraits(.isHeader)
                        Spacer()
                        if timeline.pickedDay != nil {
                            Button("Today") { timeline.pickedDay = nil }
                        }
                        settingsButton
                    }
                    DayEditor(day: timeline.pickedDay ?? timeline.today)
                }
                .padding(24)
            }
            .toolbar(.hidden, for: .navigationBar)
            }
            .frame(width: 400)
        }
    }

    private var pickedDaySheet: Binding<PickedDay?> {
        Binding(
            get: { timeline.pickedDay.map(PickedDay.init(key:)) },
            set: { timeline.pickedDay = $0?.key }
        )
    }
}

struct PickedDay: Identifiable {
    let key: String
    var id: String { key }
}
