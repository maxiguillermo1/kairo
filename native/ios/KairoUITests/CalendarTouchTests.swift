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

    /// Which of the two looks is driven. A Debug build opens in the classic one unless told, so a run
    /// that did not say drove the classic one alone, whatever it was taken to show.
    private enum Look: String {
        case classic, pages
    }

    private func open(_ look: Look, _ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-pagesLook", look == .pages ? "YES" : "NO", "-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoTab", "year", "-KairoStore", "touch-\(UUID().uuidString).db", "-KairoHears", "YES"] + arguments
        app.launch()
        // The look on the screen is the one this test is of: only the new one has its own title.
        XCTAssertTrue(app.buttons["Previous \(arguments.contains("month") ? "month" : arguments.contains("week") ? "week" : "year")"].firstMatch.waitForExistence(timeout: 40), "the calendar never opened")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "pages-title").firstMatch.exists, look == .pages, "this is not the \(look.rawValue) look")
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
    /// (The misses on record are runs 51897128964, not explained, and 52032042632, a stalled Mac.)
    private func swipe(_ app: XCUIApplication, _ span: String, from: (CGFloat, CGFloat), to: (CGFloat, CGFloat), _ why: String, until holds: (String) -> Bool) {
        let began = Date()
        drag(app, from: from, to: to)
        let took = Date().timeIntervalSince(began)
        if answered(app, span, holds) { return }
        // A swipe takes two to four seconds to make here, finding the app included. On a stalled Mac
        // one took eleven (run 52032042632): XCTest was still handing the touch over long after a
        // finger would have gone, so that was no swipe, and says nothing about the calendar. Nothing
        // was shown either way, which is not a pass: the test fails and says it is the Mac.
        if took > 7 {
            print("TOUCH again | \(span) | the Mac took \(Int(took)) seconds to make swipe 1, so it was no swipe")
            return XCTFail("NOT JUDGED: the Mac took \(Int(took)) seconds to make the first swipe, so this says nothing about the calendar")
        }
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

    func testTheYearScrollsAndStillDoesAfterAPressAndDrag() { theYearScrolls(.classic) }
    func testPagesTheYearScrollsAndStillDoesAfterAPressAndDrag() { theYearScrolls(.pages) }

    private func theYearScrolls(_ look: Look) {
        // Letters make the days large, so the year is longer than any screen.
        let app = open(look, ["-KairoLetters", "YES"])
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

    func testASwipeTurnsTheYear() { aSwipeTurnsTheYear(.classic) }
    func testPagesASwipeTurnsTheYear() { aSwipeTurnsTheYear(.pages) }

    private func aSwipeTurnsTheYear(_ look: Look) {
        let app = open(look, [])
        let year = shown(app, "year")
        swipe(app, "year", from: (0.1, 0.5), to: (0.42, 0.5), "a swipe to the right did not show the year before") { $0 == String((Int(year) ?? 0) - 1) }
        swipe(app, "year", from: (0.42, 0.5), to: (0.1, 0.5), "a swipe to the left did not come back") { $0 == year }
        drag(app, from: (0.42, 0.5), to: (0.1, 0.5))
        XCTAssertEqual(shown(app, "year"), year, "a swipe went to a year still to come")
        XCTAssertFalse(app.buttons["More for this day"].exists && app.buttons["Done"].exists, "a swipe opened a day")
    }

    /// A finger that goes across slowly, in about a second and a half, turns the calendar as a quick
    /// one does.
    func testASlowSwipeTurnsTheMonth() { aSlowSwipeTurnsTheMonth(.classic) }
    func testPagesASlowSwipeTurnsTheMonth() { aSlowSwipeTurnsTheMonth(.pages) }

    private func aSlowSwipeTurnsTheMonth(_ look: Look) {
        let app = open(look, ["-KairoSpan", "month"])
        let now = shown(app, "month")
        func slowly(from: CGFloat, to: CGFloat) {
            app.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.4))
                .press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.4)), withVelocity: XCUIGestureVelocity(rawValue: 90), thenHoldForDuration: 0.05)
        }
        slowly(from: 0.1, to: 0.45)
        XCTAssertTrue(answered(app, "month") { $0 != now && !$0.isEmpty }, "a slow swipe to the right did not show the month before")
        XCTAssertFalse(app.buttons["Done"].exists, "a slow swipe opened a day")
        slowly(from: 0.45, to: 0.1)
        XCTAssertTrue(answered(app, "month") { $0 == now }, "a slow swipe to the left did not come back")
    }

    func testASwipeTurnsTheMonthAndTheWeek() { aSwipeTurnsTheMonthAndTheWeek(.classic) }
    func testPagesASwipeTurnsTheMonthAndTheWeek() { aSwipeTurnsTheMonthAndTheWeek(.pages) }

    private func aSwipeTurnsTheMonthAndTheWeek(_ look: Look) {
        for span in ["month", "week"] {
            let app = open(look, ["-KairoSpan", span])
            let now = shown(app, span)
            swipe(app, span, from: (0.1, 0.4), to: (0.42, 0.4), "a swipe to the right did not show the \(span) before") { $0 != now && !$0.isEmpty }
            XCTAssertFalse(app.buttons["Done"].exists, "a swipe across a \(span) opened a day")
            swipe(app, span, from: (0.42, 0.4), to: (0.1, 0.4), "a swipe to the left did not come back to this \(span)") { $0 == now }
            app.terminate()
        }
    }
}
