import Observation
import SwiftUI
import UIKit
import UserNotifications

/// One question in the evening, on a day that has no mood yet (decision 26). Off until the person
/// turns it on. The iPhone itself sends it: nothing leaves the phone, and it never says a mood.
///
/// The core says which evenings (`eveningDays`): the next fourteen, without today once it has a
/// mood. They are set again each time Kairo opens and when today's mood changes, so someone who
/// stops opening Kairo stops being asked.
@Observable
@MainActor
final class EveningReminder: NSObject, UNUserNotificationCenterDelegate {
    /// A UI test's choice stays with its own store, as the lock's does.
    private static func key(_ name: String) -> String {
        #if DEBUG
        if let store = UserDefaults.standard.string(forKey: "KairoStore") { return "\(name)-\(store)" }
        #endif
        return name
    }

    private static let halfPastEight: UInt16 = 20 * 60 + 30

    private(set) var enabled: Bool
    /// Minutes after midnight, on the phone's own clock.
    private(set) var minutes: UInt16
    /// iOS will not show Kairo's notifications, whatever Kairo is set to.
    private(set) var refused = false
    /// The iPhone's own question about notifications is on the screen.
    private(set) var asking = false
    /// The day whose evening question was tapped, until the screens have opened it.
    var tapped: String?

    @ObservationIgnored private var today: String?
    @ObservationIgnored private var logged = false
    /// The evenings iOS should be holding.
    @ObservationIgnored private var wanted: Set<String> = []

    /// Made before the app has finished launching, because iOS hands over the tap that opened Kairo
    /// only to a delegate that is already there.
    override init() {
        let kept = UserDefaults.standard
        enabled = kept.bool(forKey: Self.key("eveningReminder"))
        let time = Self.key("eveningReminderMinutes")
        minutes = kept.object(forKey: time) == nil ? Self.halfPastEight : UInt16(exactly: kept.integer(forKey: time)) ?? Self.halfPastEight
        super.init()
        UNUserNotificationCenter.current().delegate = self
    }

    /// Whether the person will be asked tonight and after, which takes Kairo's yes and iOS's.
    var on: Bool { (enabled || asking) && !refused }

    func set(_ on: Bool) async {
        guard !asking else { return }
        if on {
            asking = true
            refused = false
            refused = !(await Self.askToNotify())
            asking = false
        }
        enabled = on && !refused
        UserDefaults.standard.set(enabled, forKey: Self.key("eveningReminder"))
        plan()
    }

    func set(minutes: UInt16) {
        self.minutes = minutes
        UserDefaults.standard.set(Int(minutes), forKey: Self.key("eveningReminderMinutes"))
        plan()
    }

    /// Notifications can be turned off for Kairo in the iPhone's own Settings at any time.
    func checkAllowed() async {
        guard enabled, !asking else { return }
        refused = !(await Self.mayNotify())
    }

    /// What Kairo now knows about today.
    func follow(today: String, logged: Bool) {
        self.today = today
        self.logged = logged
        plan()
    }

    /// Sets the evenings to come. Each is named by its day, so setting one again replaces it, and an
    /// evening is taken away by name. Not "remove all, then add": iOS removes in its own time, and
    /// allowing notifications plans twice in a row (the answer, and Kairo coming back to the front),
    /// so the second removal could take what had just been added.
    private func plan() {
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        // Off is off whether or not today is known yet. In Prototype Mode it never is, and the
        // switch once said off with the evenings still to come.
        guard enabled else {
            wanted = []
            center.removeAllPendingNotificationRequests()
            return
        }
        guard let today, let days = try? eveningDays(today: today, now: ReminderTime.minutes(of: Date()), at: minutes, logged: logged) else { return }
        // Any evening iOS holds that is not one of these goes: tonight's once today has a mood, and the
        // fifteenth once that mood is taken back. By name, and against what is wanted when iOS answers.
        wanted = Set(days)
        Task {
            let over = await Self.pending().filter { !wanted.contains($0) }
            if !over.isEmpty { center.removePendingNotificationRequests(withIdentifiers: over) }
        }
        for day in days {
            let words = UNMutableNotificationContent()
            words.title = "How was today?"
            words.body = "Add it to your year."
            words.sound = .default
            var when = DateComponents()
            when.calendar = Calendar(identifier: .gregorian)
            when.year = DayKey.year(of: day)
            when.month = DayKey.month(of: day)
            when.day = Int(day.suffix(2))
            when.hour = Int(minutes) / 60
            when.minute = Int(minutes) % 60
            let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
            center.add(UNNotificationRequest(identifier: day, content: words, trigger: trigger), withCompletionHandler: nil)
        }
    }

    nonisolated private static func pending() async -> [String] {
        await UNUserNotificationCenter.current().pendingNotificationRequests().map(\.identifier)
    }

    nonisolated private static func askToNotify() async -> Bool {
        #if DEBUG
        if let answer = testAnswer { return answer }
        #endif
        return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    nonisolated private static func mayNotify() async -> Bool {
        #if DEBUG
        if let answer = testAnswer { return answer }
        #endif
        return await UNUserNotificationCenter.current().notificationSettings().authorizationStatus != .denied
    }

    #if DEBUG
    /// iOS asks once for each install, so a UI test that needs a certain answer gives it.
    nonisolated private static var testAnswer: Bool? {
        ProcessInfo.processInfo.environment["KAIRO_NOTIFY_ANSWER"].map { $0 == "yes" }
    }

    /// The evenings iOS itself is holding, for a UI test: how many, and the first.
    nonisolated static func held() async -> String {
        let days = await pending().sorted()
        return "evenings \(days.count) from \(days.first ?? "none")"
    }
    #endif

    // MARK: The tap

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let day = response.notification.request.identifier
        Task { @MainActor in self.tapped = day }
        completionHandler()
    }
}

/// Tells the reminder what day it is and whether it has a mood, once the core has said so.
struct FollowsToday: ViewModifier {
    @Environment(Timeline.self) private var timeline
    @Environment(EveningReminder.self) private var evening
    @Environment(\.scenePhase) private var scenePhase

    private struct Known: Equatable {
        let today: String
        let logged: Bool
    }

    /// Nothing until today has been read: a day not read yet looks like a day with no mood.
    private var known: Known? {
        let today = timeline.today
        // In Prototype Mode today belongs to a made-up person: the real question is left as it was.
        guard !Prototype.on, timeline.habits[today] != nil else { return nil }
        return Known(today: today, logged: timeline.entries[today] != nil)
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: known, initial: true) { _, now in
                if let now { evening.follow(today: now.today, logged: now.logged) }
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                guard phase == .active else { return }
                if let known { evening.follow(today: known.today, logged: known.logged) }
                Task { await evening.checkAllowed() }
            }
    }
}

/// The reminder's rows, the same in Settings and in the welcome.
struct EveningReminderRows: View {
    @Environment(EveningReminder.self) private var evening
    @Environment(\.openURL) private var openURL

    static let promise = "One question in the evening, and only if today has no mood yet. It stops by itself after two weeks away."

    var body: some View {
        Toggle("Evening Reminder", isOn: Binding(
            get: { evening.on },
            set: { on in Task { await evening.set(on) } }
        ))
        if evening.on, evening.enabled {
            DatePicker("Time", selection: Binding(
                get: { ReminderTime.date(minutes: evening.minutes) },
                set: { evening.set(minutes: ReminderTime.minutes(of: $0)) }
            ), displayedComponents: .hourAndMinute)
        }
        if evening.refused {
            Button("Allow Notifications in iPhone Settings") {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
            }
        }
    }
}
