import Foundation

/// A reminder's time of day. The core keeps it as minutes after midnight; these turn that into
/// what the person reads and what a time picker holds.
enum ReminderTime {
    /// Today at that time of day, for a picker and for formatting.
    static func date(minutes: UInt16) -> Date {
        let calendar = Calendar.current
        let start = calendar.startOfDay(for: Date())
        return calendar.date(bySettingHour: Int(minutes) / 60, minute: Int(minutes) % 60, second: 0, of: start) ?? start
    }

    static func minutes(of date: Date) -> UInt16 {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return UInt16((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
    }

    /// The time as the phone writes times, such as 9:30 AM or 09:30.
    static func label(minutes: UInt16) -> String {
        date(minutes: minutes).formatted(date: .omitted, time: .shortened)
    }
}

extension DayReminder: Identifiable {}
