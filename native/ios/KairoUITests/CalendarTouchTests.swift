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

    /// A swipe, made again when the calendar did not answer it. Once, on a CI Mac, the first two
    /// tests on an iPhone Simulator that had just started had their swipes go unanswered, minutes
    /// after the same tests passed on the iPad in the same job and with the scroll test passing
    /// right after them (run 51897128964). The cause is not known; a synthesized swipe delivered too
    /// slowly to be one is the guess. A frozen calendar answers none of the three, so it still
    /// fails. A swipe made again is printed, so how often shows.
    private func swipe(_ app: XCUIApplication, _ span: String, from: (CGFloat, CGFloat), to: (CGFloat, CGFloat), _ why: String, until holds: (String) -> Bool) {
        for attempt in 1...3 {
            drag(app, from: from, to: to)
            for _ in 0..<8 {
                if holds(shown(app, span)) { return }
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            }
            print("TOUCH again | \(span) | swipe \(attempt) was not answered")
        }
        XCTFail("\(why): it shows \(shown(app, span))")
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
