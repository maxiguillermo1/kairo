import Foundation

/// What reading in an export did, in the words Settings shows.
enum ImportWords {
    static func summary(of report: ImportReport) -> String {
        var added: [String] = []
        if report.daysAdded > 0 { added.append(count(report.daysAdded, "day", "days")) }
        if report.checkOffsAdded > 0 { added.append(count(report.checkOffsAdded, "habit check-off", "habit check-offs")) }
        if report.remindersAdded > 0 { added.append(count(report.remindersAdded, "reminder", "reminders")) }
        let changed = report.daysChanged + report.remindersChanged + report.habitChoicesChanged

        var lines: [String] = []
        if !added.isEmpty { lines.append("Added \(list(added)).") }
        if changed > 0 { lines.append("Updated \(count(changed, "thing", "things")) the file had a newer copy of.") }
        if lines.isEmpty { lines.append("Everything in this file was already here.") }
        if report.goalsLeftOut > 0 {
            lines.append("\(count(report.goalsLeftOut, "goal", "goals")) stayed in the file. This build has no goals yet.")
        }
        if report.reminderTimesLeftOut > 0 {
            lines.append("\(count(report.reminderTimesLeftOut, "reminder", "reminders")) came in without a time of day.")
        }
        if report.unreadable > 0 {
            lines.append("\(count(report.unreadable, "item", "items")) in the file could not be read and stayed there.")
        }
        return lines.joined(separator: " ")
    }

    private static func count(_ number: UInt32, _ one: String, _ many: String) -> String {
        number == 1 ? "1 \(one)" : "\(number) \(many)"
    }

    private static func list(_ parts: [String]) -> String {
        guard parts.count > 1, let last = parts.last else { return parts.first ?? "" }
        return parts.dropLast().joined(separator: ", ") + " and " + last
    }
}
