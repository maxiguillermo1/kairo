import Foundation

/// The time now. A Debug build launched with `-KairoToday 2026-06-20` stands on that day, at the time of
/// day it is, so a test of what a year holds does not depend on when it runs.
enum Clock {
    static var now: Date {
        #if DEBUG
        if let key = UserDefaults.standard.string(forKey: "KairoToday"), let day = DayKey.date(for: key) {
            let time = Calendar.current.dateComponents([.hour, .minute, .second], from: Date())
            return Calendar.current.date(bySettingHour: time.hour ?? 12, minute: time.minute ?? 0, second: time.second ?? 0, of: day) ?? day
        }
        #endif
        return Date()
    }
}

/// A calendar day as the Rust core names it: `YYYY-MM-DD` on the person's own calendar.
/// Keys are always Gregorian, whatever calendar the phone shows.
enum DayKey {
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    static func key(for date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1, parts.month ?? 1, parts.day ?? 1)
    }

    static func key(year: Int, month: Int, day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }

    /// Dates are put into words on the same calendar the keys are on. The phone's own calendar may
    /// be another one (Islamic, Hebrew, Buddhist), and its month names over these days would be wrong.
    private static var words: Date.FormatStyle {
        var style = Date.FormatStyle.dateTime
        style.calendar = calendar
        return style
    }

    static func date(for key: String) -> Date? {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }

    static func year(of key: String) -> Int {
        Int(key.prefix(4)) ?? calendar.component(.year, from: Date())
    }

    static func month(of key: String) -> Int {
        Int(key.dropFirst(5).prefix(2)) ?? 1
    }

    /// "Friday, December 11" for the editor's title.
    static func title(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.wide).month(.wide).day())
    }

    /// The same with its year, "Saturday, December 23, 2023", for a day not in `today`'s year.
    static func title(for key: String, seenFrom today: String) -> String {
        guard year(of: key) != year(of: today), let date = date(for: key) else { return title(for: key) }
        return date.formatted(words.weekday(.wide).month(.wide).day().year())
    }

    /// "December", in the phone's language. (A calendar built by hand has no locale, and its own
    /// month names come out as "M12".)
    static func monthName(_ month: Int) -> String {
        guard let date = calendar.date(from: DateComponents(year: 2001, month: month, day: 15, hour: 12)) else { return "" }
        return date.formatted(words.month(.wide))
    }

    /// "Dec", over a month on the year map.
    static func monthShort(_ month: Int) -> String {
        guard let date = calendar.date(from: DateComponents(year: 2001, month: month, day: 15, hour: 12)) else { return "" }
        return date.formatted(words.month(.abbreviated))
    }

    /// "Saturday".
    static func weekday(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.wide))
    }

    /// "Sat".
    static func weekdayShort(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.abbreviated))
    }

    /// "Thursday, Dec 24" over Today's title.
    static func eyebrow(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.wide).month(.abbreviated).day())
    }

    /// "Saturday 12" for a journal row under its month.
    static func weekdayAndDay(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.wide).day())
    }

    /// "December 2026" for a journal section.
    static func monthTitle(for key: String) -> String {
        guard let date = date(for: key) else { return String(key.prefix(7)) }
        return date.formatted(words.month(.wide).year())
    }

    /// "Dec 6 – 12, 2026" for a week, from its first and last day.
    static func weekTitle(from first: String, to last: String) -> String {
        guard let start = date(for: first), let end = date(for: last) else { return first }
        let style = Date.IntervalFormatStyle(date: .abbreviated, time: .omitted, calendar: calendar)
        return (start..<end).formatted(style)
    }

    /// "Fri, Dec 11" above a finger dragging across the year.
    static func glance(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.weekday(.abbreviated).month(.abbreviated).day())
    }

    /// "Dec 11, 2026" for a journal row.
    static func short(for key: String) -> String {
        guard let date = date(for: key) else { return key }
        return date.formatted(words.month(.abbreviated).day().year())
    }
}
