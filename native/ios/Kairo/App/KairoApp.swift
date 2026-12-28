import SwiftUI
import UIKit

@main
struct KairoApp: App {
    @State private var timeline: Timeline
    @State private var lock = PrivacyLock()
    @State private var evening: EveningReminder
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    @AppStorage(MoodPalette.key) private var palette = MoodPalette.current
    @AppStorage(KairoTwo.key) private var kairoTwo = false
    @AppStorage(Prototype.key) private var prototype = false
    @AppStorage(Pages.key) private var pagesChosen = Pages.byDefault

    init() {
        _timeline = State(initialValue: KairoApp.openTimeline())
        _evening = State(initialValue: EveningReminder())
        let launch = Date()
        Task.detached(priority: .utility) { PhotoPrep.sweep(before: launch) }
    }

    var body: some Scene {
        WindowGroup {
            let covered = lock.enabled && (lock.sealed || scenePhase != .active)
            let pages = Pages.on(pagesChosen)
            RootView()
                // Another store is another Kairo: every screen is made again over it.
                .id(ObjectIdentifier(timeline))
                .modifier(FollowsToday())
                .accessibilityHidden(covered)
                // The cover is its own window above every sheet; an overlay here would sit under
                // any sheet left open, and the app switcher's picture would show that sheet.
                .onChange(of: covered, initial: true) { _, now in
                    CoverWindow.shared.show(now, lock: lock)
                }
                // Turning the lock on or off rewrites the widgets: no moods in them while it is on.
                .onChange(of: lock.enabled) { _, _ in timeline.feedWidgets() }
                // Every screen draws moods in the palette chosen in Settings, and so do the widgets.
                .environment(\.moodPalette, pages ? Pages.palette(palette) : palette)
                // Pages is drawn on the quiet look's paper.
                .environment(\.kairoTwo, kairoTwo || pages)
                .environment(\.pages, pages)
                .onChange(of: palette) { _, _ in timeline.feedWidgets() }
                // Prototype Mode in Settings: the made-up person's store, or back to the person's own.
                .onChange(of: prototype) { _, _ in
                    timeline = KairoApp.openTimeline()
                    Task { await timeline.refresh() }
                }
                .environment(timeline)
                .environment(lock)
                .environment(evening)
                .onDuoStage()
                .preferredColorScheme(appearance.scheme)
                .task {
                    lock.sceneChanged(to: .active)
                    await timeline.refresh()
                }
                .onChange(of: scenePhase) { _, phase in
                    lock.sceneChanged(to: phase)
                    if phase == .active {
                        Task { await timeline.refresh() }
                    } else if phase == .background {
                        Task { await timeline.keepCopy() }
                    }
                }
                // Midnight, or the clock or time zone being set, while Kairo is open: "Today" moves on.
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
                    Task { await timeline.refresh() }
                }
        }
    }

    /// Opens the store in the app's Documents folder. `-KairoDemo YES` opens a separate demo file
    /// and paints its year, so the year map can be seen full without touching the real days. It is
    /// in Debug builds and the Release build `measure-fluid.sh` makes (`KAIRO_MEASURE`), never in
    /// the build that ships.
    @MainActor
    private static func openTimeline() -> Timeline {
        #if DEBUG || KAIRO_MEASURE
        let demo = UserDefaults.standard.bool(forKey: "KairoDemo")
        #else
        let demo = false
        #endif
        // Prototype Mode (Settings) shows a made-up person's years from a store of its own.
        let prototype = !demo && Prototype.on
        var file = demo ? "demo.db" : (prototype ? Prototype.file : "kairo.db")
        #if DEBUG
        // UI tests name their own file, so each run starts empty and never sees the person's days.
        if let named = UserDefaults.standard.string(forKey: "KairoStore"), named.hasSuffix(".db"), !named.contains("/") {
            file = prototype ? "prototype-" + named : named
        }
        #endif
        do {
            let folder = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            FileSeal.seal(folder)
            let path = folder.appendingPathComponent(file).path
            if !demo, !prototype, !FileManager.default.fileExists(atPath: path) { WelcomeView.storeWasNew() }
            #if DEBUG
            // `-KairoDamage YES`: the store's file is ruined before it opens, for the rescue's test, and
            // its write-ahead log is gone with it. With the log still there SQLite reads the days
            // from the log and nothing is lost (run 51723064838, and the core's test of that).
            if UserDefaults.standard.bool(forKey: "KairoDamage") {
                try Data("ruined".utf8).write(to: URL(fileURLWithPath: path))
                for end in ["-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + end) }
            }
            #endif
            var photos = demo ? "demo-photos" : (prototype ? Prototype.photos : "day-photos")
            #if DEBUG
            // A store a test names has photos of its own, so clearing it never reaches the person's.
            if let named = UserDefaults.standard.string(forKey: "KairoStore"), file.hasSuffix(named) { photos += "-" + named }
            #endif
            let core = try Kairo.open(path: path, photosFolder: folder.appendingPathComponent(photos).path)
            // The made-up life, written once and topped up with the days since.
            if prototype { _ = try core.fillPrototype(today: DayKey.key(for: Clock.now)) }
            // `-KairoDemoOpenOnly YES` opens the demo file as it is, so a launch measured after the
            // first is Kairo opening, not the demo being written (`measure-launch.sh`).
            if demo, !UserDefaults.standard.bool(forKey: "KairoDemoOpenOnly") {
                let today = DayKey.key(for: Clock.now)
                let year = DayKey.year(of: today)
                _ = try core.fillDemoYear(year: Int32(year), throughDay: today)
                // `-KairoDemoYears 3`: three whole years before this one too, for looking back.
                let earlier = UserDefaults.standard.integer(forKey: "KairoDemoYears")
                for back in stride(from: 1, through: min(earlier, 10), by: 1) {
                    _ = try core.fillDemoYear(year: Int32(year - back), throughDay: "\(year - back)-12-31")
                }
            }
            #if DEBUG
            // `-KairoDemoMoments YES`: the demo year's days hold things besides moods, so their
            // shapes can be looked at.
            if demo, UserDefaults.standard.bool(forKey: "KairoDemoMoments") {
                let today = DayKey.key(for: Clock.now)
                try core.fillDemoMoments(year: Int32(DayKey.year(of: today)), throughDay: today)
            }
            #endif
            #if DEBUG
            // `-KairoFullDay YES`: today with something in every section, for screenshots and the
            // accessibility audit: two habits done, two reminders (one done, one with a time), a goal.
            if demo, UserDefaults.standard.bool(forKey: "KairoFullDay") {
                let today = DayKey.key(for: Clock.now)
                _ = try core.setHabitChecked(day: today, habit: .workout, checked: true)
                _ = try core.setHabitChecked(day: today, habit: .drinkWater, checked: true)
                if try core.dayView(day: today).reminders.isEmpty {
                    _ = try core.addReminder(day: today, title: "Call Mom")
                    let both = try core.addReminder(day: today, title: "Water the plants before leaving")
                    if let first = both.first { try core.setReminderDone(id: first.id, done: true) }
                    if let last = both.last { try core.setReminderTime(id: last.id, minutes: 9 * 60 + 30) }
                    let goals = try core.addGoal(day: today, title: "Stretch every morning", days: 0)
                    if let goal = goals.first { _ = try core.setGoalDone(id: goal.id, day: today, done: true) }
                }
            }
            #endif
            #if DEBUG
            if UserDefaults.standard.string(forKey: "KairoFixture") == "june" { try juneWeek(in: core) }
            #endif
            LaunchLog.phase("opened")
            return Timeline(core: core, problem: core.rescuedFrom().map(Timeline.rescued), feedsWidgets: !prototype)
        } catch {
            return Timeline(core: nil, problem: Timeline.message(of: error))
        }
    }

    #if DEBUG
    /// `-KairoFixture june`: the week of June 14 to 20, 2026, holding 1, 2, 0, 3, 1, 2 and 4 things, the
    /// same on every machine. Wednesday the 17th holds a shift, the gym and a call home.
    private static func juneWeek(in core: Kairo) throws {
        let habits: [HabitKind] = [.workout, .drinkWater, .readBook]
        let days: [(day: String, mood: MoodGrade, note: String, habits: Int)] = [
            ("2026-06-14", .b, "Slow Sunday.", 0),
            ("2026-06-15", .a, "First day back.", 1),
            ("2026-06-16", .c, "", 0),
            ("2026-06-17", .aPlus, "", 0),
            ("2026-06-18", .b, "Rain all day.", 0),
            ("2026-06-19", .d, "Slept badly.", 1),
            ("2026-06-20", .a, "Dinner with friends.", 3),
        ]
        for each in days where try core.dayView(day: each.day).entry == nil {
            _ = try core.setMood(day: each.day, mood: each.mood)
            if !each.note.isEmpty { _ = try core.setNote(day: each.day, note: each.note) }
            for habit in habits.prefix(each.habits) {
                _ = try core.setHabitChecked(day: each.day, habit: habit, checked: true)
            }
            guard each.day == "2026-06-17" else { continue }
            for title in ["Shift", "Gym", "Call home"] {
                if let made = try core.addReminder(day: each.day, title: title).last {
                    try core.setReminderDone(id: made.id, done: true)
                }
            }
        }
    }
    #endif
}
