import Foundation
import SwiftUI

/// The app's one model. It owns the Rust core and what the screens show. Screens ask it to change
/// a day; it asks the core, then publishes what the core says the day now holds.
@MainActor
final class Timeline: ObservableObject {
    @Published private(set) var today: String
    @Published private(set) var yearMap: YearMap?
    @Published private(set) var journal: [DayEntry] = []
    @Published private(set) var entries: [String: DayEntry] = [:]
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

    private func ask<T>(_ work: @escaping (Kairo) throws -> T) async -> T? {
        guard let core else { return nil }
        do {
            return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, Error>) in
                queue.async {
                    do {
                        continuation.resume(returning: try work(core))
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
            }
        } catch {
            problem = Timeline.message(of: error)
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

    /// Reads everything the screens show. Called at launch and when the app comes back to the front.
    func refresh() async {
        today = DayKey.key(for: Date())
        await loadYear()
        await loadJournal()
        await load(day: today)
        if let pickedDay {
            await load(day: pickedDay)
        }
    }

    func loadYear() async {
        let year = shownYear
        if let map = await ask({ try $0.yearMap(year: Int32(year)) }), year == shownYear {
            yearMap = map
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
    }

    func show(year: Int) {
        shownYear = year
        Task { await loadYear() }
    }

    func setMood(_ mood: MoodGrade, on day: String) {
        Task {
            if let saved = await ask({ try $0.setMood(day: day, mood: mood) }) {
                entries[day] = saved
                await loadYear()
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
                await loadYear()
                await loadJournal()
            }
        }
    }
}
