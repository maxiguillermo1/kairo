import XCTest

/// The calendar answers a finger: up and down scroll it, sideways goes to the next or the last year,
/// month or week, and a press-and-drag leaves it as it was. Maxi's iPhone Duo had it frozen, opened
/// and closed (2026-12-24), so `build.sh` runs these on an iPhone and on the wide layout. Every touch
/// is on the left of the screen, which is the calendar in both.
@MainActor
final class CalendarTouchTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func open(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoTab", "year", "-KairoStore", "touch-\(UUID().uuidString).db"] + arguments
        app.launch()
        return app
    }

    private func drag(_ app: XCUIApplication, from: (CGFloat, CGFloat), to: (CGFloat, CGFloat), holding: TimeInterval = 0.02) {
        app.coordinate(withNormalizedOffset: CGVector(dx: from.0, dy: from.1))
            .press(forDuration: holding, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: to.0, dy: to.1)), withVelocity: .fast, thenHoldForDuration: 0.05)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
    }

    /// The arrow's value is the title: the year, month or week showing.
    private func shown(_ app: XCUIApplication, _ span: String) -> String {
        let arrow = app.buttons["Previous \(span)"]
        XCTAssertTrue(arrow.waitForExistence(timeout: 40), "the calendar never showed a \(span)")
        return arrow.value as? String ?? ""
    }

    /// A swipe the calendar must answer the first time. These tests are where one swipe is held to
    /// working, so a swipe that goes unanswered fails the test even when a later one is answered.
    /// It is made again only to say which failure this is: a calendar that answers no swipe (frozen,
    /// as on the Duo) or one that missed a single swipe. Why a single swipe is missed is not known.
    /// It happened once, on an iPhone Simulator that had just started (run 51897128964), and in none
    /// of the eight runs read after it; until 2026-12-26 a second try was allowed to pass the test.
    private func swipe(_ app: XCUIApplication, _ span: String, from: (CGFloat, CGFloat), to: (CGFloat, CGFloat), _ why: String, until holds: (String) -> Bool) {
        drag(app, from: from, to: to)
        if answered(app, span, holds) { return }
        let first = shown(app, span)
        printPicture(of: "\(span) swipe unanswered")
        var later = 0
        for attempt in 2...3 where later == 0 {
            drag(app, from: from, to: to)
            if answered(app, span, holds) { later = attempt }
        }
        let after = later > 0 ? "swipe \(later) was answered" : "two more were not answered either"
        print("TOUCH again | \(span) | swipe 1 was not answered within 2 seconds and it showed \(first); \(after); it shows \(shown(app, span)) now")
        XCTFail("\(why): the first swipe was not answered (it showed \(first)); \(after). The cause is not known.")
    }

    /// Whether the title became what the swipe should make it, looked at for two seconds.
    private func answered(_ app: XCUIApplication, _ span: String, _ holds: (String) -> Bool) -> Bool {
        for _ in 0..<8 {
            if holds(shown(app, span)) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    /// The screen as a picture in the log, where a failed run can be read from (`build.sh` prints it).
    private func printPicture(of what: String) {
        guard let jpeg = XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.35) else { return }
        let name = "fail-" + what.lowercased().map { $0.isLetter ? String($0) : "-" }.joined()
        print("SHOT-BEGIN \(name)\n\(jpeg.base64EncodedString(options: .lineLength76Characters))\nSHOT-END")
    }

    func testTheYearScrollsAndStillDoesAfterAPressAndDrag() {
        // Letters make the days large, so the year is longer than any screen.
        let app = open(["-KairoLetters", "YES"])
        let year = shown(app, "year")
        // June is near the middle in every layout, so it can move either way.
        let june = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "June \(year)")).firstMatch
        XCTAssertTrue(june.waitForExistence(timeout: 20), "the year has no June")
        func place() -> CGFloat { june.frame.minY }
        drag(app, from: (0.25, 0.35), to: (0.25, 0.75))
        drag(app, from: (0.25, 0.35), to: (0.25, 0.75))
        let top = place()
        drag(app, from: (0.25, 0.7), to: (0.25, 0.4))
        XCTAssertLessThan(place(), top - 60, "the year did not scroll under a finger on it")

        let still = place()
        drag(app, from: (0.1, 0.5), to: (0.4, 0.5), holding: 0.8)
        XCTAssertEqual(shown(app, "year"), year, "a press-and-drag turned the year")
        XCTAssertEqual(place(), still, accuracy: 3, "the year scrolled under a press-and-drag")
        drag(app, from: (0.25, 0.4), to: (0.25, 0.7))
        XCTAssertGreaterThan(place(), still + 60, "the year stayed frozen after a press-and-drag")
    }

    func testASwipeTurnsTheYear() {
        let app = open([])
        let year = shown(app, "year")
        swipe(app, "year", from: (0.1, 0.5), to: (0.42, 0.5), "a swipe to the right did not show the year before") { $0 == String((Int(year) ?? 0) - 1) }
        swipe(app, "year", from: (0.42, 0.5), to: (0.1, 0.5), "a swipe to the left did not come back") { $0 == year }
        drag(app, from: (0.42, 0.5), to: (0.1, 0.5))
        XCTAssertEqual(shown(app, "year"), year, "a swipe went to a year still to come")
        XCTAssertFalse(app.buttons["More for this day"].exists && app.navigationBars.buttons["Done"].exists, "a swipe opened a day")
    }

    /// A finger that goes across slowly turns the calendar as a quick one does. The system's swipe
    /// recognizer gives up on a slow one: on a stalled Mac a swipe that took seconds to arrive was
    /// ignored and the next, quick one answered (run 52032042632), which is also what a person who
    /// moves slowly would have met.
    func testASlowSwipeTurnsTheMonth() {
        let app = open(["-KairoSpan", "month"])
        let now = shown(app, "month")
        func slowly(from: CGFloat, to: CGFloat) {
            app.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.4))
                .press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.4)), withVelocity: XCUIGestureVelocity(rawValue: 90), thenHoldForDuration: 0.05)
        }
        slowly(from: 0.1, to: 0.45)
        XCTAssertTrue(answered(app, "month") { $0 != now && !$0.isEmpty }, "a slow swipe to the right did not show the month before")
        XCTAssertFalse(app.navigationBars.buttons["Done"].exists, "a slow swipe opened a day")
        slowly(from: 0.45, to: 0.1)
        XCTAssertTrue(answered(app, "month") { $0 == now }, "a slow swipe to the left did not come back")
    }

    func testASwipeTurnsTheMonthAndTheWeek() {
        for span in ["month", "week"] {
            let app = open(["-KairoSpan", span])
            let now = shown(app, span)
            swipe(app, span, from: (0.1, 0.4), to: (0.42, 0.4), "a swipe to the right did not show the \(span) before") { $0 != now && !$0.isEmpty }
            XCTAssertFalse(app.navigationBars.buttons["Done"].exists, "a swipe across a \(span) opened a day")
            swipe(app, span, from: (0.42, 0.4), to: (0.1, 0.4), "a swipe to the left did not come back to this \(span)") { $0 == now }
            app.terminate()
        }
    }
}
