import Foundation
import Observation
import SwiftUI
import WidgetKit

/// The app's one model. It owns the Rust core and what the screens show. Screens ask it to change
/// a day; it asks the core, then publishes what the core says the day now holds.
///
/// Observed per property (Observation): a screen redraws only when something it read changes, so
/// a saved note does not redraw the year, and a picked mood does not redraw the journal's rows.
@MainActor
@Observable
final class Timeline {
    private(set) var today: String
    /// year → its map. The Year screen shows one year and Today shows this month, which can be
    /// in different years, so each is kept under its own year.
    private(set) var yearMaps: [Int: YearMap] = [:]
    private(set) var journal: [DayEntry] = []
    private(set) var entries: [String: DayEntry] = [:]
    private(set) var habits: [String: [HabitState]] = [:]
    private(set) var reminders: [String: [DayReminder]] = [:]
    /// day → its goals and where each stands on that day.
    private(set) var goals: [String: [DayGoal]] = [:]
    /// day → the same day a year before, when it had a mood.
    private(set) var yearsAgo: [String: [DayEntry]] = [:]
    /// day → the paths of its photos, oldest first.
    private(set) var photos: [String: [String]] = [:]
    /// The calendar screen's year. Follows `calendarDay`.
    private(set) var shownYear: Int
    /// How much the calendar screen shows: the year, one month or one week.
    private(set) var span: Span = .year
    /// The day the calendar screen rests on. Its year, month or week is what shows, and the
    /// arrows move it by the span. The core does the stepping.
    private(set) var calendarDay: String
    /// Whether the Steps habit shows, and its goal.
    private(set) var steps = Steps(shown: false, goal: 10_000)
    /// day → its step count from Health, as last read. Never stored.
    private(set) var stepCounts: [String: UInt32] = [:]
    /// Which average the line under the color key shows: a tap moves it year, month, week.
    var averageSpan: Span = .year
    /// The average of the week `calendarDay` is in.
    private(set) var weekAverage: Average?
    /// year → what can fairly be said about it, for "Your year".
    private(set) var insights: [Int: [YearInsight]] = [:]
    /// How the year, month and week `calendarDay` is in compare with the ones before, in points,
    /// where both have a mood.
    private(set) var averageChanges: [Span: Int32] = [:]
    /// What the widgets were last handed, so an unchanged month does not redraw them.
    @ObservationIgnored private var lastFed: WidgetSnapshot?
    /// The week `calendarDay` is in, while the calendar shows a week.
    private(set) var week: [WeekDay] = []
    /// The day open in the editor beside Today's own: a day picked on the year map or in the journal.
    var pickedDay: String?
    var problem: String?
    /// day → the grade just touched, drawn at once while the core keeps it, so a tap answers the
    /// finger in the same frame. The core's answer replaces it; a refusal takes it away again.
    private(set) var touchedMood: [String: MoodGrade] = [:]

    private let core: Kairo?
    /// True when the store could not be opened at launch: the screens then say so, instead of
    /// showing empty days that look like days lost.
    var cannotOpen: Bool { core == nil }
    /// The core's calls take turns on this queue, off the main thread, in the order they were asked.
    private let queue = DispatchQueue(label: "com.maxiguillermo.kairo.core", qos: .userInitiated)

    /// False for Prototype Mode's made-up person. The widgets are the person's own, and there is one
    /// file for them: a timeline that is not the person's never writes it, so their month stays on
    /// the Home Screen while Prototype Mode is on, and a late read of the made-up store cannot
    /// replace it after the switch back.
    private let feedsWidgets: Bool

    init(core: Kairo?, problem: String? = nil, feedsWidgets: Bool = true) {
        let now = DayKey.key(for: Clock.now)
        self.core = core
        self.feedsWidgets = feedsWidgets
        self.today = now
        self.shownYear = DayKey.year(of: now)
        self.calendarDay = now
        #if DEBUG
        // `-KairoSpan month` or `week`, for a screenshot of that view.
        switch UserDefaults.standard.string(forKey: "KairoSpan") {
        case "month": span = .month
        case "week": span = .week
        default: break
        }
        #endif
        self.problem = problem
    }

    /// Asks the core on its queue. Nil when there is no core, which `problem` already says.
    private func attempt<T: Sendable>(_ work: @escaping @Sendable (Kairo) throws -> T) async -> Result<T, Error>? {
        guard let core else { return nil }
        return await withCheckedContinuation { (continuation: CheckedContinuation<Result<T, Error>, Never>) in
            queue.async {
                continuation.resume(returning: Result { try work(core) })
            }
        }
    }

    /// Asks the core, and shows what went wrong if something did.
    private func ask<T: Sendable>(_ work: @escaping @Sendable (Kairo) throws -> T) async -> T? {
        switch await attempt(work) {
        case .success(let value):
            return value
        case .failure(let error):
            problem = Timeline.message(of: error)
            return nil
        case nil:
            return nil
        }
    }

    /// The core's own sentence for what went wrong.
    static func message(of error: Error) -> String {
        if let error = error as? KairoError {
            switch error {
            case .BadRequest(let message), .Storage(let message):
                return message
            }
        }
        return error.localizedDescription
    }

    /// What a person is told when the store was damaged and the safety copy took its place.
    static func rescued(from madeMs: Int64) -> String {
        let made = Date(timeIntervalSince1970: Double(madeMs) / 1000).formatted(date: .abbreviated, time: .shortened)
        return "Kairo's file was damaged, so it went back to its own copy from \(made). Anything you changed after that needs adding again."
    }

    /// Makes the safety copy again when something changed. It fails quietly: the days are in the
    /// store itself, and a damaged one is rescued, and said so, the next time Kairo opens.
    func keepCopy() async {
        _ = await attempt { try $0.keepCopy() }
    }

    /// Reads everything the screens show. Called at launch, when the app comes back to the front,
    /// and when the day changes under it (midnight, or the clock or time zone being set).
    func refresh() async {
        // A read asked for while one runs is answered by it: at launch the first appearance and
        // the move to active both ask, and two full reads held Today back (measure-launch.sh,
        // run 51174573319). It reads again only when what it read may be old: the day moved on,
        // or the store was replaced as a whole while it read (Clear All Data, an import).
        guard !refreshing else { return }
        refreshing = true
        var seen: Int
        repeat {
            seen = storeReplaced
            await readEverything()
        } while today != DayKey.key(for: Clock.now) || storeReplaced != seen
        refreshing = false
        await keepCopy()
    }

    private var refreshing = false
    /// Counts Clear All Data and imports, so a read that began before one knows to read again.
    private var storeReplaced = 0

    private func readEverything() async {
        LaunchLog.refreshStarted()
        LaunchLog.phase("read")
        let was = today
        today = DayKey.key(for: Clock.now)
        // A calendar left on today follows it into the new day. One left elsewhere stays.
        if calendarDay == was {
            calendarDay = today
            shownYear = DayKey.year(of: today)
        }
        // What Today shows comes first: its day, whether Steps shows, and this month under it.
        // The other tabs' reads follow, so the first frame a person can use is not held for them.
        await load(day: today)
        LaunchLog.phase("day")
        if let read = await ask({ try $0.steps() }) {
            update(\.steps, to: read)
        }
        LaunchLog.phase("steps")
        await loadYear(DayKey.year(of: today))
        LaunchLog.phase("year")
        LaunchLog.todayRead()
        if shownYear != DayKey.year(of: today) {
            await loadYear(shownYear)
        }
        await loadAverages()
        if span == .week {
            await loadWeek()
        }
        await loadJournal()
        if let pickedDay {
            await load(day: pickedDay)
        }
    }

    /// Sets a value only when it changed. A write is what tells the screens reading it to draw
    /// again, so reading back an unchanged year or journal draws nothing.
    private func update<Value: Equatable>(_ path: ReferenceWritableKeyPath<Timeline, Value>, to value: Value) {
        if self[keyPath: path] != value {
            self[keyPath: path] = value
        }
    }

    func loadYear(_ year: Int) async {
        // The map first: Today and the year draw it. The sentences open only from Your Year.
        let day = today
        if let map = await ask({ try $0.yearMap(year: Int32(year), today: day) }) {
            update(\.yearMaps[year], to: map)
            if year == DayKey.year(of: today) {
                feedWidgets()
            }
        }
        if let insights = await ask({ try $0.yearInsights(year: Int32(year), today: day) }) {
            update(\.insights[year], to: insights)
        }
    }

    /// Reads again the year a changed day is in, when a screen is showing that year.
    private func reloadYear(of day: String) async {
        let year = DayKey.year(of: day)
        if year == shownYear || year == DayKey.year(of: today) {
            await loadYear(year)
        }
    }

    /// Reads the week again when the calendar is showing one.
    private func reloadWeek() async {
        if span == .week {
            await loadWeek()
        }
        await loadAverages()
    }

    func loadJournal() async {
        // As many days as are already shown, so reading again after a change keeps older pages.
        let limit = UInt32(max(Timeline.journalPage, journal.count))
        if let page = await ask({ try $0.journal(before: nil, limit: limit) }) {
            update(\.journal, to: page)
            journalComplete = page.count < Int(limit)
        }
    }

    /// Puts one day's change into the journal as shown, newest first, instead of reading every
    /// shown day again: a note saved after each pause in typing re-read up to all of them (e/acc's
    /// review). A day older than every one shown waits for its page, unless every day is shown.
    private func patchJournal(_ day: String, to entry: DayEntry?) {
        var next = journal
        if let at = next.firstIndex(where: { $0.day == day }) {
            if let entry {
                next[at] = entry
            } else {
                next.remove(at: at)
            }
        } else if let entry {
            if let at = next.firstIndex(where: { $0.day < day }) {
                next.insert(entry, at: at)
            } else if journalComplete || next.isEmpty {
                next.append(entry)
            }
        }
        update(\.journal, to: next)
    }

    /// Days the journal reads at a time.
    private static let journalPage = 400
    /// True once the journal holds every day with a mood.
    private(set) var journalComplete = false

    /// The next page of older days, when the journal's last row comes into view.
    func loadMoreJournal() async {
        guard !journalComplete, let oldest = journal.last?.day else { return }
        let limit = UInt32(Timeline.journalPage)
        if let page = await ask({ try $0.journal(before: oldest, limit: limit) }) {
            // Another read may have run meanwhile: add only days older than what is shown now.
            let floor = journal.last?.day ?? oldest
            journal.append(contentsOf: page.filter { $0.day < floor })
            journalComplete = page.count < Int(limit)
        }
    }

    /// Reads the day in one call to the core and keeps what changed.
    func load(day: String) async {
        guard let view = await ask({ try $0.dayView(day: day) }) else { return }
        update(\.entries[day], to: view.entry)
        update(\.habits[day], to: view.habits)
        update(\.reminders[day], to: view.reminders)
        update(\.photos[day], to: view.photos)
        update(\.yearsAgo[day], to: view.yearsAgo)
        update(\.goals[day], to: view.goals)
    }

    /// Clear All Data: everything the person put in goes, here and in the core, and the screens start
    /// over. False when some of it stayed, which `problem` then says: all of it, or a photo.
    func clearAll() async -> Bool {
        // Counted before it starts: a photo still being read belongs to what is being cleared.
        clears += 1
        let photosWent = await ask({ try $0.clearAll() })
        let cleared = photosWent != nil
        // Only what went is forgotten. One that failed leaves the day on the screen, and what is being
        // written on it, as they were.
        if cleared {
            pickedDay = nil
            forgetLoaded()
            emptied += 1
        }
        storeReplaced += 1
        await refresh()
        if photosWent == false {
            problem = "Your days are cleared. A photo could not be removed, and Kairo tries again each time it opens."
        }
        return photosWent == true
    }

    /// How many times Clear All Data was asked for: a photo picked before one is not added after it.
    private(set) var clears = 0
    /// How many times it finished: only then do half-typed words go too.
    private(set) var emptied = 0

    /// Drops everything read from the store, every day and every year, after the store changed
    /// under it as a whole (Clear All Data, an import). Each field read from the core is here, so
    /// nothing shown afterwards is from before; `refresh()` then reads what is there now.
    private func forgetLoaded() {
        yearMaps = [:]
        journal = []
        entries = [:]
        habits = [:]
        reminders = [:]
        goals = [:]
        yearsAgo = [:]
        photos = [:]
        stepCounts = [:]
        insights = [:]
        averageChanges = [:]
        weekAverage = nil
        week = []
        touchedMood = [:]
        journalComplete = false
        lastFed = nil
    }

    /// Reads in a file the React Native Kairo exported, then shows what the phone now holds. The
    /// words that come back say what changed, or why the file was not read; Settings shows them.
    func importExport(from url: URL) async -> (read: Bool, words: String) {
        // A file picked from Files is only readable between these two calls.
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        let path = url.path
        switch await attempt({ try $0.importExport(path: path) }) {
        case .success(let report):
            forgetLoaded()
            storeReplaced += 1
            await refresh()
            return (true, ImportWords.summary(of: report))
        case .failure(let error):
            return (false, Timeline.message(of: error))
        case nil:
            return (false, problem ?? "Kairo could not open its data.")
        }
    }

    /// The text of Export My Data, or nothing when the core could not make it.
    func exportData() async -> String? {
        await ask({ try $0.exportData() })
    }

    /// True when the core kept the reminder, so the field that held its words can be emptied.
    func addReminder(_ title: String, on day: String) async -> Bool {
        guard let list = await ask({ try $0.addReminder(day: day, title: title) }) else { return false }
        reminders[day] = list
        return true
    }

    func setReminder(_ id: String, done: Bool, on day: String) {
        Task {
            _ = await ask({ try $0.setReminderDone(id: id, done: done) })
            await load(day: day)
            await reloadYear(of: day)
        }
    }

    /// Gives the reminder a time of day in minutes after midnight, or takes it away with nil.
    func setReminder(_ id: String, time minutes: UInt16?, on day: String) {
        Task {
            _ = await ask({ try $0.setReminderTime(id: id, minutes: minutes) })
            await load(day: day)
        }
    }

    func deleteReminder(_ id: String, on day: String) {
        Task {
            _ = await ask({ try $0.deleteReminder(id: id) })
            await load(day: day)
            await reloadYear(of: day)
        }
    }

    /// Keeps a smaller JPEG copy of each picked photo, in the order picked, after the day's own.
    /// The picked data is not kept. `before` is `clears` as it was when they were picked: a photo that
    /// took until after Clear All Data to read is not put back into what was just emptied.
    func addPhotos(from pictures: [Data], on day: String, before: Int) async {
        for data in pictures {
            let prepared = await Task.detached(priority: .userInitiated) { PhotoPrep.jpegCopy(of: data) }.value
            guard let prepared else {
                problem = "Kairo could not read one of those photos."
                continue
            }
            defer { try? FileManager.default.removeItem(at: prepared) }
            guard clears == before else { return }
            if let kept = await ask({ try $0.addDayPhoto(day: day, sourcePath: prepared.path) }) {
                update(\.photos[day], to: kept)
            }
        }
        await reloadYear(of: day)
    }

    func removePhoto(_ path: String, on day: String) {
        Task {
            if let left = await ask({ try $0.removeDayPhoto(day: day, path: path) }) {
                update(\.photos[day], to: left)
                await reloadYear(of: day)
            }
        }
    }

    func setHabit(_ habit: HabitKind, checked: Bool, on day: String) {
        Task {
            if let states = await ask({ try $0.setHabitChecked(day: day, habit: habit, checked: checked) }) {
                habits[day] = states
                await reloadYear(of: day)
            }
        }
    }

    /// Shows or hides a habit, then reads every loaded day again, since it shows or hides on all of them.
    func setHabit(_ habit: HabitKind, tracked: Bool) {
        Task {
            if await ask({ try $0.setHabitTracked(habit: habit, tracked: tracked) }) != nil {
                for day in habits.keys {
                    await load(day: day)
                }
                // A hidden habit no longer shapes its days.
                for year in yearMaps.keys { await loadYear(year) }
            }
        }
    }

    /// Shows the year, a month or a week, around the same day.
    func show(_ span: Span) {
        guard span != self.span else { return }
        self.span = span
        Task { await loadCalendar() }
    }

    /// Moves the calendar `by` spans, back when negative.
    func step(by: Int) {
        guard let next = try? stepDay(day: calendarDay, span: span, by: Int32(by)) else { return }
        calendarDay = next
        shownYear = DayKey.year(of: next)
        Task { await loadCalendar() }
    }

    /// True when the next step would only show days still to come.
    var calendarAtToday: Bool {
        switch span {
        case .year: return calendarDay.prefix(4) >= today.prefix(4)
        case .month: return calendarDay.prefix(7) >= today.prefix(7)
        case .week: return (week.last?.day ?? calendarDay) >= today
        }
    }

    private func loadCalendar() async {
        await loadYear(shownYear)
        await loadAverages()
        if span == .week {
            await loadWeek()
        }
    }

    /// The week's average and how each span compares with the one before.
    private func loadAverages() async {
        let day = calendarDay
        let today = today
        if let average = await ask({ try $0.weekAverage(day: day, today: today) }) {
            update(\.weekAverage, to: average)
        }
        var changes: [Span: Int32] = [:]
        for span in [Span.year, .month, .week] {
            if let change = await ask({ try $0.averageChange(day: day, span: span, today: today) }), let change {
                changes[span] = change
            }
        }
        update(\.averageChanges, to: changes)
    }

    private func loadWeek() async {
        let day = calendarDay
        if let days = await ask({ try $0.weekView(day: day) }) {
            update(\.week, to: days)
        }
    }

    /// The grade the day shows: the one just touched, else the one the core holds.
    func shownMood(on day: String) -> MoodGrade? {
        touchedMood[day] ?? entries[day]?.mood
    }

    func setMood(_ mood: MoodGrade, on day: String) {
        touchedMood[day] = mood
        Task {
            let saved = await ask({ try $0.setMood(day: day, mood: mood) })
            if let saved {
                update(\.entries[day], to: saved)
            }
            // A later touch on the same day stays drawn until its own answer comes.
            if touchedMood[day] == mood {
                touchedMood[day] = nil
            }
            if let saved {
                patchJournal(day, to: saved)
                await reloadYear(of: day)
                await reloadWeek()
            }
        }
    }

    func setNote(_ note: String, on day: String) {
        Task {
            if let saved = await ask({ try $0.setNote(day: day, note: note) }) {
                entries[day] = saved
                patchJournal(day, to: saved)
                await reloadYear(of: day)
                await reloadWeek()
            }
        }
    }

    func delete(day: String) {
        Task {
            if await ask({ try $0.deleteDay(day: day) }) != nil {
                entries[day] = nil
                patchJournal(day, to: nil)
                await reloadYear(of: day)
                await reloadWeek()
            }
        }
    }

    /// Shows or hides Steps, or sets its goal. Turning Steps on asks to read from Health the
    /// first time.
    func setSteps(shown: Bool, goal: UInt32) {
        Task {
            if shown && !steps.shown {
                await StepsReader.askToRead()
            }
            if let kept = await ask({ try $0.setSteps(shown: shown, goal: goal) }) {
                update(\.steps, to: kept)
                if kept.shown {
                    await readSteps(on: today)
                }
            }
        }
    }

    /// Reads the day's steps from Health again.
    func readSteps(on day: String) async {
        guard steps.shown, let count = await StepsReader.count(on: day) else { return }
        update(\.stepCounts[day], to: count)
    }

    /// How many pages deep a day is drawn, once its year has been read.
    func pages(on day: String) -> Int? {
        yearMaps[DayKey.year(of: day)]?.days.first { $0.day == day }.map { Int($0.pages) }
    }

    /// Hands the widgets this month as it now is, and asks them to draw again when it changed. With
    /// Lock with Face ID on, they get the month's shape and no moods, so a widget never shows what
    /// the lock keeps.
    func feedWidgets() {
        let locked = UserDefaults.standard.bool(forKey: PrivacyLock.key)
        guard feedsWidgets else {
            // Not this timeline's month to write. The lock still holds: turned on while Prototype
            // Mode is on, the person's own moods come off the widgets now, not at the switch back.
            if locked, var held = WidgetSnapshot.read(), !held.days.isEmpty || held.average != nil {
                held.days = [:]
                held.average = nil
                held.averageLetter = nil
                if held.write() { WidgetCenter.shared.reloadAllTimelines() }
            }
            return
        }
        let palette = MoodPalette.saved
        let year = DayKey.year(of: today)
        let month = DayKey.month(of: today)
        guard let map = yearMaps[year], let shape = map.months.first(where: { Int($0.month) == month }) else { return }
        var days: [Int: WidgetSnapshot.Paint] = [:]
        for day in map.days where Int(day.month) == month && !locked {
            days[Int(day.dayOfMonth)] = day.mood.widgetPaint(in: palette)
        }
        let snapshot = WidgetSnapshot(
            made: today,
            monthName: DayKey.monthName(month),
            daysInMonth: Int(shape.days),
            firstWeekday: Int(shape.firstWeekday),
            days: days,
            today: Int(today.suffix(2)) ?? 1,
            average: locked ? nil : shape.average.map { "\($0.percent)%" },
            averageLetter: locked ? nil : shape.average.map { $0.grade.letter }
        )
        guard snapshot != lastFed else { return }
        // Remembered as handed over only once it is written. Set before the write, a write that
        // failed was never tried again: with the lock just turned on, moods would stay on a widget.
        guard snapshot.write() else { return }
        lastFed = snapshot
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// True when the core kept the goal, so the field that held its words can be emptied.
    func addGoal(_ title: String, on day: String) async -> Bool {
        guard let list = await ask({ try $0.addGoal(day: day, title: title, days: 0) }) else { return false }
        update(\.goals[day], to: list)
        return true
    }

    func setGoal(_ id: String, done: Bool, on day: String) {
        Task {
            if let list = await ask({ try $0.setGoalDone(id: id, day: day, done: done) }) {
                update(\.goals[day], to: list)
            }
            // A goal's days show on every loaded day.
            for other in goals.keys where other != day {
                await load(day: other)
            }
            await reloadYear(of: day)
        }
    }

    func removeGoal(_ id: String, on day: String) {
        Task {
            if let list = await ask({ try $0.removeGoal(id: id, day: day) }) {
                update(\.goals[day], to: list)
            }
            for other in goals.keys where other != day {
                await load(day: other)
            }
            // A removed goal takes its days with it, in any year.
            for year in yearMaps.keys { await loadYear(year) }
        }
    }
}
