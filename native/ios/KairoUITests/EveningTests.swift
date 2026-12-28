import XCTest

/// The welcome a new Kairo opens with, and the evening question (decision 26), with the iPhone's own
/// permission alert, its own queue of notifications and its own banner.
@MainActor
final class EveningTests: XCTestCase {
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func kairo(_ name: String, _ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", name] + arguments
        return app
    }

    private func expect(_ element: XCUIElement, within timeout: TimeInterval, _ message: String, line: UInt = #line) {
        if element.waitForExistence(timeout: timeout) { return }
        let held = XCUIApplication().staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'evenings '")).firstMatch
        if held.exists { print("EVENING held | \(held.label)") }
        for line in XCUIApplication().debugDescription.split(separator: "\n").prefix(150) { print("SCREEN: \(line)") }
        for line in springboard.debugDescription.split(separator: "\n").prefix(150) { print("SPRINGBOARD: \(line)") }
        XCTFail(message, line: line)
    }

    private func flip(_ toggle: XCUIElement) {
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
    }

    /// Turns the reminder on, and says yes to iOS if this install has not been asked before.
    private func turnOn(_ toggle: XCUIElement) {
        flip(toggle)
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 10) { allow.tap() }
        let on = expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: toggle)
        wait(for: [on], timeout: 20)
    }

    /// Too close to midnight, tonight's evening passes or the day turns while a test is on it.
    private func letMidnightPass() {
        func minuteNow() -> Int {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: Date())
            return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        }
        while minuteNow() > 1430 { sleep(20) }
    }

    private func key(daysFromNow days: Int) -> String {
        let calendar = Calendar(identifier: .gregorian)
        let parts = calendar.dateComponents([.year, .month, .day], from: calendar.date(byAdding: .day, value: days, to: Date()) ?? Date())
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// A new Kairo says what it is once. Start opens Today, and the next launch goes straight there.
    func testTheWelcomeShowsOnceAndStartOpensToday() {
        let app = kairo("welcome-\(UUID().uuidString).db", ["-KairoWelcome", "YES"])
        app.launch()
        let start = app.buttons["Start"]
        expect(start, within: 40, "a new Kairo did not open on its welcome")
        XCTAssertTrue(app.staticTexts["Welcome to Kairo"].exists)
        XCTAssertEqual(app.switches["Evening Reminder"].value as? String, "0", "the reminder was on before anyone asked for it")
        XCTAssertFalse(app.segmentedControls["mood"].exists)
        // Closed before Start was pressed, it is still there.
        app.terminate()
        app.launch()
        expect(start, within: 40, "the welcome was lost when Kairo closed before Start")
        start.tap()
        expect(app.segmentedControls["mood"], within: 20, "Start did not open Today")
        app.terminate()
        app.launch()
        expect(app.segmentedControls["mood"], within: 40, "Today did not open")
        XCTAssertFalse(start.exists, "the welcome showed a second time")
    }

    /// iOS holds fourteen evenings from today. Today's leaves when the day gets a mood, and all of
    /// them when the reminder is turned off.
    func testTheEveningsFollowTodaysMood() {
        letMidnightPass()
        let store = "evenings-\(UUID().uuidString).db"
        // One minute to midnight, so tonight is still to come.
        let app = kairo(store, ["-KairoProbe", "YES", "-eveningReminderMinutes-\(store)", "1439"])
        app.launch()
        let mood = app.segmentedControls["mood"].buttons["B"]
        expect(mood, within: 40, "Today did not open")
        app.buttons["Settings"].tap()
        let toggle = app.switches["Evening Reminder"]
        expect(toggle, within: 10, "Settings has no Evening Reminder")
        XCTAssertEqual(toggle.value as? String, "0")
        expect(app.staticTexts["evenings 0 from none"], within: 15, "iOS held an evening before the reminder was on")
        turnOn(toggle)
        expect(app.staticTexts["evenings 14 from \(key(daysFromNow: 0))"], within: 20, "iOS does not hold fourteen evenings from today")
        app.navigationBars["Settings"].buttons["Done"].tap()

        mood.tap()
        app.buttons["Settings"].tap()
        expect(app.staticTexts["evenings 14 from \(key(daysFromNow: 1))"], within: 20, "a day with a mood is still asked about tonight")

        // The mood taken back: tonight is asked about again, and the evening added at the far end goes.
        app.navigationBars["Settings"].buttons["Done"].tap()
        app.buttons["More for this day"].tap()
        app.buttons["Remove Mood and Note"].tap()
        let remove = app.buttons["Remove"].firstMatch
        expect(remove, within: 10, "removing a day did not ask first")
        remove.tap()
        app.buttons["Settings"].tap()
        expect(app.staticTexts["evenings 14 from \(key(daysFromNow: 0))"], within: 20, "a mood taken back left a fifteenth evening")
        flip(toggle)
        expect(app.staticTexts["evenings 0 from none"], within: 20, "turned off, the reminder left evenings with iOS")
    }

    /// Turned off, no evening is left with iOS, even in a Kairo that opened in Prototype Mode, where
    /// the reminder is never told what day it is. The switch once said off while up to fourteen
    /// questions were still to come.
    func testTurnedOffInPrototypeModeNoEveningIsLeft() {
        letMidnightPass()
        let store = "off-\(UUID().uuidString).db"
        let mine = kairo(store, ["-KairoProbe", "YES", "-eveningReminderMinutes-\(store)", "1439"])
        mine.launch()
        expect(mine.buttons["Settings"], within: 40, "Today did not open")
        mine.buttons["Settings"].tap()
        let toggle = mine.switches["Evening Reminder"]
        expect(toggle, within: 10, "Settings has no Evening Reminder")
        turnOn(toggle)
        expect(mine.staticTexts["evenings 14 from \(key(daysFromNow: 0))"], within: 20, "iOS does not hold fourteen evenings from today")
        mine.terminate()

        let app = kairo(store, ["-KairoProbe", "YES", "-prototypeMode-\(store)", "YES"])
        app.launch()
        expect(app.buttons["Settings"], within: 60, "Prototype Mode did not open")
        app.buttons["Settings"].tap()
        let again = app.switches["Evening Reminder"]
        expect(again, within: 10, "Settings has no Evening Reminder")
        // Opening in Prototype Mode leaves the person's own evenings as they were.
        expect(app.staticTexts["evenings 14 from \(key(daysFromNow: 0))"], within: 20, "Prototype Mode changed the person's evenings")
        flip(again)
        expect(app.staticTexts["evenings 0 from none"], within: 20, "turned off, the reminder left evenings with iOS")
    }

    /// The person said no to iOS: the switch goes back to off and the way to change it shows.
    func testARefusedReminderSaysWhereToAllowIt() {
        let app = kairo("refused-\(UUID().uuidString).db")
        app.launchEnvironment["KAIRO_NOTIFY_ANSWER"] = "no"
        app.launch()
        expect(app.buttons["Settings"], within: 40, "Today did not open")
        app.buttons["Settings"].tap()
        let toggle = app.switches["Evening Reminder"]
        expect(toggle, within: 10, "Settings has no Evening Reminder")
        flip(toggle)
        expect(app.buttons["Allow Notifications in iPhone Settings"], within: 15, "a refused reminder does not say where to allow it")
        XCTAssertEqual(toggle.value as? String, "0", "the switch says on, and nothing would come")
    }

    /// The whole of it: the time comes, the iPhone asks, and a tap opens today's moods from wherever
    /// Kairo was left.
    func testTheQuestionComesAndOpensToday() {
        let store = "asks-\(UUID().uuidString).db"
        func minuteNow() -> Int {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: Date())
            return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        }
        // Too close to midnight there is no tonight left to ask in.
        while minuteNow() > 1430 { sleep(20) }
        // Settings first, for iOS's permission; then a time three minutes away.
        let first = kairo(store)
        first.launch()
        expect(first.buttons["Settings"], within: 40, "Today did not open")
        first.buttons["Settings"].tap()
        let toggle = first.switches["Evening Reminder"]
        expect(toggle, within: 10, "Settings has no Evening Reminder")
        turnOn(toggle)
        first.terminate()

        let app = kairo(store, ["-KairoTab", "year", "-eveningReminderMinutes-\(store)", String(minuteNow() + 3)])
        app.launch()
        expect(app.tabBars.buttons["Year"], within: 40, "Kairo did not open")
        XCTAssertFalse(app.segmentedControls["mood"].exists)
        sleep(5)
        XCUIDevice.shared.press(.home)

        let question = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'How was today?'")).firstMatch
        if !question.waitForExistence(timeout: 240) {
            // The banner came and went on a slow Mac: it is kept in Notification Center.
            springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.0))
                .press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)))
        }
        expect(question, within: 15, "the evening came and the iPhone did not ask")
        question.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "a tap on the question did not open Kairo")
        expect(app.segmentedControls["mood"], within: 20, "the question did not open today's moods")
    }
}
