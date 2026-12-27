import Foundation

/// What Kairo's widgets draw, written by the app into the App Group's folder whenever a day
/// changes. The widgets know nothing about grades: the app hands them each day's colors.
struct WidgetSnapshot: Codable, Equatable {
    /// A bloom: the grade's color, the lighter color it passes through, and its letter.
    struct Paint: Codable, Equatable {
        var color: UInt32
        var mid: UInt32
        var letter: String
        /// Where the bloom ends and the letter's color, for a solid palette. Nil in a snapshot
        /// from before palettes, and for the bloom: the shared pink and `ink`.
        var end: UInt32? = nil
        var ink: UInt32? = nil
    }

    /// The day this was written, `YYYY-MM-DD`. A widget drawn on a later day marks no day as today.
    var made: String
    var monthName: String
    var daysInMonth: Int
    /// 0 for Sunday.
    var firstWeekday: Int
    /// Day of the month → its paint, for days with a mood.
    var days: [Int: Paint]
    /// Today's day of the month, as of `made`.
    var today: Int
    /// "81%", the month's average, when it has a mood.
    var average: String?
    var averageLetter: String?

    static let appGroup = "group.com.maxiguillermo.kairo.native"
    static let bloomEnd: UInt32 = 0xFFB7E5
    static let bloomMidLocation = 0.78
    static let ink: UInt32 = 0x1C1C1E

    private static var file: URL? {
        #if DEBUG
        // A UI test's store keeps its own snapshot beside it. CI's unsigned build has no App Group
        // folder, and one test's month must not be read by another. The shared folder itself is
        // only ever seen on a signed build: a phone.
        if let store = UserDefaults.standard.string(forKey: "KairoStore"),
           let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
            return folder.appendingPathComponent("widget-\(store).json")
        }
        #endif
        return FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("widget.json")
    }

    static func read() -> WidgetSnapshot? {
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }

    /// Writes the snapshot. False when there is no App Group folder, as in a build without one.
    @discardableResult
    func write() -> Bool {
        guard let file = WidgetSnapshot.file, let data = try? JSONEncoder().encode(self) else { return false }
        // Readable after the first unlock since restart, so a Lock Screen widget can draw it;
        // every other Kairo file stays sealed while the phone is locked.
        return (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
    }

    /// Today's key on the phone's own clock, Gregorian, as the app names days.
    static func todayKey(now: Date = Date()) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let parts = calendar.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1, parts.month ?? 1, parts.day ?? 1)
    }
}
