import Foundation
import SwiftUI

/// The app's one model. It owns the Rust core and what the screens show. Screens ask it to change
/// a day; it asks the core, then publishes what the core says the day now holds.
@MainActor
final class Timeline: ObservableObject {
    @Published private(set) var today: String
    /// year → its map. The Year screen shows one year and Today shows this month, which can be
    /// in different years, so each is kept under its own year.
    @Published private(set) var yearMaps: [Int: YearMap] = [:]
    @Published private(set) var journal: [DayEntry] = []
    @Published private(set) var entries: [String: DayEntry] = [:]
    @Published private(set) var habits: [String: [HabitState]] = [:]
    @Published private(set) var reminders: [String: [DayReminder]] = [:]
    /// day → the path of its photo. A day without one has no key.
    @Published private(set) var photos: [String: String] = [:]
    @Published var shownYear: Int
    /// The day open in the editor beside Today's own: a day picked on the year map or in the journal.
    @Published var pickedDay: String?
    @Published var problem: String?

    private let core: Kairo?
    /// The core's calls take turns on this queue, off the main thread, in the order they were asked.
    private let queue = DispatchQueue(label: "com.maxiguillermo.kairo.core", qos: .userInitiated)

    init(core: Kairo?, problem: String? = nil) {
        let now = DayKey.key(for: Date())
        self.core = core
        self.today = now
        self.shownYear = DayKey.year(of: now)
        self.problem = problem
    }

    /// Asks the core on its queue. Nil when there is no core, which `problem` already says.
    private func attempt<T>(_ work: @escaping (Kairo) throws -> T) async -> Result<T, Error>? {
        guard let core else { return nil }
        return await withCheckedContinuation { (continuation: CheckedContinuation<Result<T, Error>, Never>) in
            queue.async {
                continuation.resume(returning: Result { try work(core) })
            }
        }
    }

    /// Asks the core, and shows what went wrong if something did.
    private func ask<T>(_ work: @escaping (Kairo) throws -> T) async -> T? {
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

    /// Reads everything the screens show. Called at launch, when the app comes back to the front,
    /// and when the day changes under it (midnight, or the clock or time zone being set).
    func refresh() async {
        let was = today
        today = DayKey.key(for: Date())
        // A Year screen left on this year follows into the new one. One left on another year stays.
        if shownYear == DayKey.year(of: was) {
            shownYear = DayKey.year(of: today)
        }
        await loadYear(shownYear)
        await loadYear(DayKey.year(of: today))
        await loadJournal()
        await load(day: today)
        if let pickedDay {
            await load(day: pickedDay)
        }
    }

    func loadYear(_ year: Int) async {
        if let map = await ask({ try $0.yearMap(year: Int32(year)) }) {
            yearMaps[year] = map
        }
    }

    /// Reads again the year a changed day is in, when a screen is showing that year.
    private func reloadYear(of day: String) async {
        let year = DayKey.year(of: day)
        if year == shownYear || year == DayKey.year(of: today) {
            await loadYear(year)
        }
    }

    func loadJournal() async {
        if let page = await ask({ try $0.journal(before: nil, limit: 400) }) {
            journal = page
        }
    }

    func load(day: String) async {
        if let found = await ask({ try $0.entry(day: day) }) {
            entries[day] = found
        }
        if let states = await ask({ try $0.dayHabits(day: day) }) {
            habits[day] = states
        }
        if let path = await ask({ try $0.dayPhoto(day: day) }) {
            photos[day] = path
        }
        await loadReminders(day: day)
    }

    private func loadReminders(day: String) async {
        if let list = await ask({ try $0.dayReminders(day: day) }) {
            reminders[day] = list
        }
    }

    /// Clear All Data: everything the person put in goes, here and in the core, and the screens start over.
    func clearAll() {
        Task {
            if await ask({ try $0.clearAll() }) != nil {
                entries = [:]
                habits = [:]
                reminders = [:]
                photos = [:]
                pickedDay = nil
                await refresh()
            }
        }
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
            entries = [:]
            habits = [:]
            reminders = [:]
            await refresh()
            return (true, ImportWords.summary(of: report))
        case .failure(let error):
            return (false, Timeline.message(of: error))
        case nil:
            return (false, problem ?? "Kairo could not open its data.")
        }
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
            await loadReminders(day: day)
        }
    }

    /// Gives the reminder a time of day in minutes after midnight, or takes it away with nil.
    func setReminder(_ id: String, time minutes: UInt16?, on day: String) {
        Task {
            _ = await ask({ try $0.setReminderTime(id: id, minutes: minutes) })
            await loadReminders(day: day)
        }
    }

    func deleteReminder(_ id: String, on day: String) {
        Task {
            _ = await ask({ try $0.deleteReminder(id: id) })
            await loadReminders(day: day)
        }
    }

    /// Keeps a smaller JPEG copy of the picked photo as the day's photo. The picked data is not kept.
    func setPhoto(from data: Data, on day: String) async {
        let prepared = await Task.detached(priority: .userInitiated) { PhotoPrep.jpegCopy(of: data) }.value
        guard let prepared else {
            problem = "Kairo could not read that photo."
            return
        }
        defer { try? FileManager.default.removeItem(at: prepared) }
        if let kept = await ask({ try $0.setDayPhoto(day: day, sourcePath: prepared.path) }) {
            photos[day] = kept
        }
    }

    func removePhoto(on day: String) {
        Task {
            if await ask({ try $0.removeDayPhoto(day: day) }) != nil {
                photos[day] = nil
            }
        }
    }

    func setHabit(_ habit: HabitKind, checked: Bool, on day: String) {
        Task {
            if let states = await ask({ try $0.setHabitChecked(day: day, habit: habit, checked: checked) }) {
                habits[day] = states
            }
        }
    }

    /// Shows or hides a habit, then reads every loaded day again, since it shows or hides on all of them.
    func setHabit(_ habit: HabitKind, tracked: Bool) {
        Task {
            if await ask({ try $0.setHabitTracked(habit: habit, tracked: tracked) }) != nil {
                for day in habits.keys {
                    if let states = await ask({ try $0.dayHabits(day: day) }) {
                        habits[day] = states
                    }
                }
            }
        }
    }

    func show(year: Int) {
        shownYear = year
        Task { await loadYear(year) }
    }

    func setMood(_ mood: MoodGrade, on day: String) {
        Task {
            if let saved = await ask({ try $0.setMood(day: day, mood: mood) }) {
                entries[day] = saved
                await reloadYear(of: day)
                await loadJournal()
            }
        }
    }

    func setNote(_ note: String, on day: String) {
        Task {
            if let saved = await ask({ try $0.setNote(day: day, note: note) }) {
                entries[day] = saved
                await loadJournal()
            }
        }
    }

    func delete(day: String) {
        Task {
            if await ask({ try $0.deleteDay(day: day) }) != nil {
                entries[day] = nil
                await reloadYear(of: day)
                await loadJournal()
            }
        }
    }
}
