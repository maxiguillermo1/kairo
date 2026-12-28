import XCTest

/// Folding an iPhone Duo keeps the person's place and their words.
///
/// These run on an iPad, where the app stands on a stage of the Duo's own sizes and goes from closed
/// to open to upright and back in one session (`DuoStage`). That is the app's real change of layout,
/// size class and insets. It is not a hinge: how the phone moves is for a phone to show.
@MainActor
final class FoldTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func open(_ poses: String, _ arguments: [String], store: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-pagesLook", "YES", "-KairoStage", poses, "-KairoStore", store ?? "fold-\(UUID().uuidString).db"] + arguments
        app.launch()
        // One pose has no button to the next, only the app on its stage.
        let there = poses.contains(",") ? app.buttons["stage-next"] : app.descendants(matching: .any).matching(identifier: "pages-tabs").firstMatch
        XCTAssertTrue(there.waitForExistence(timeout: 40), "the stage never opened")
        return app
    }

    private static let demo = ["-KairoDemo", "YES", "-KairoDemoYears", "2"]

    /// The next pose, and the wait until the app is in it.
    private func fold(_ app: XCUIApplication, to pose: String, line: UInt = #line) {
        app.buttons["stage-next"].tap()
        XCTAssertTrue(wait(5) { app.buttons["stage-next"].label == "Pose \(pose)" }, "the stage did not go to \(pose)", line: line)
    }

    private func wait(_ seconds: TimeInterval, _ holds: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if holds() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return holds()
    }

    private func isShowing(_ app: XCUIApplication, tab: String) -> Bool {
        let button = app.descendants(matching: .any).matching(identifier: "pages-tabs").buttons[tab].firstMatch
        return button.waitForExistence(timeout: 10) && button.isSelected
    }

    private func keyboard(on field: XCUIElement) -> Bool {
        (field.value(forKey: "hasKeyboardFocus") as? Bool) == true
    }

    private func picture(_ name: String) {
        guard let jpeg = XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.3) else { return }
        print("SHOT-BEGIN fold-\(name)\n\(jpeg.base64EncodedString(options: .lineLength76Characters))\nSHOT-END")
    }

    /// A finger down the closed stage, which stands at the foot of the screen in its middle.
    private func drag(_ app: XCUIApplication, from: CGFloat, to: CGFloat) {
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let foot = app.frame.height - 698
        origin.withOffset(CGVector(dx: app.frame.width / 2 - 60, dy: foot + from))
            .press(forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: app.frame.width / 2 - 60, dy: foot + to)))
    }

    // MARK: The place

    /// Year, an earlier one, scrolled: opened and closed with nothing picked, it is that year, there.
    func testYearComesBackAsItWas() {
        let app = open("closed,open,upright,closed", Self.demo + ["-KairoTab", "year", "-KairoLetters", "YES"])
        app.buttons["Previous year"].tap()
        let year = String(Calendar(identifier: .gregorian).component(.year, from: Date()) - 1)
        XCTAssertTrue(wait(10) { app.buttons["Previous year"].value as? String == year })
        let month = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "June \(year)")).firstMatch
        XCTAssertTrue(month.waitForExistence(timeout: 20))
        let top = month.frame.minY
        drag(app, from: 500, to: 250)
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        let left = month.frame.minY
        XCTAssertLessThan(left, top - 60, "the year did not scroll, so its place says nothing")

        fold(app, to: "open")
        XCTAssertTrue(wait(10) { app.buttons["Previous year"].value as? String == year }, "opened, it is another year")
        fold(app, to: "upright")
        fold(app, to: "closed")
        XCTAssertTrue(isShowing(app, tab: "Year"), "closing went to another tab")
        XCTAssertEqual(app.buttons["Previous year"].value as? String, year)
        XCTAssertTrue(wait(5) { abs(month.frame.minY - left) < 3 }, "June was at \(left) and is at \(month.frame.minY)")
    }

    /// Month and week, moved back: the same span and the same one of them.
    func testMonthAndWeekComeBackAsTheyWere() {
        for span in ["month", "week"] {
            let app = open("closed,open,closed", Self.demo + ["-KairoTab", "year", "-KairoSpan", span])
            let arrow = app.buttons["Previous \(span)"]
            XCTAssertTrue(arrow.waitForExistence(timeout: 20))
            let now = arrow.value as? String
            arrow.tap()
            XCTAssertTrue(wait(10) { arrow.value as? String != now })
            let earlier = arrow.value as? String
            fold(app, to: "open")
            XCTAssertTrue(wait(10) { arrow.exists && arrow.value as? String == earlier }, "opened, it is another \(span)")
            fold(app, to: "closed")
            XCTAssertTrue(isShowing(app, tab: "Year"), "closing went to another tab")
            XCTAssertEqual(arrow.value as? String, earlier)
            app.terminate()
        }
    }

    func testJournalComesBackWhereItWasScrolled() {
        let app = open("closed,open,closed", Self.demo + ["-KairoTab", "journal"])
        XCTAssertTrue(app.staticTexts["journal"].firstMatch.waitForExistence(timeout: 30) || app.buttons["journal"].firstMatch.exists)
        for _ in 0..<3 { drag(app, from: 560, to: 160) }
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        // A row in the middle of the page, by its own name.
        let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS ', mood '")).allElementsBoundByIndex
        guard let row = rows.first(where: { $0.frame.minY > app.frame.height - 500 }) else { return XCTFail("the journal has no rows") }
        let (name, left) = (row.label, row.frame.minY)
        fold(app, to: "open")
        XCTAssertTrue(app.buttons[name].firstMatch.waitForExistence(timeout: 10), "opened, the journal is somewhere else")
        fold(app, to: "closed")
        XCTAssertTrue(isShowing(app, tab: "Journal"), "closing went to another tab")
        let again = app.buttons[name].firstMatch
        XCTAssertTrue(wait(5) { again.exists && abs(again.frame.minY - left) < 3 }, "\(name) was at \(left) and is at \(again.exists ? again.frame.minY : -1)")
    }

    func testTodayComesBackToToday() {
        let app = open("closed,open,closed", Self.demo)
        XCTAssertTrue(app.buttons["B, Good"].waitForExistence(timeout: 30))
        fold(app, to: "open")
        XCTAssertTrue(app.buttons["Previous year"].waitForExistence(timeout: 10), "opened, there is no calendar")
        fold(app, to: "closed")
        XCTAssertTrue(isShowing(app, tab: "Today"), "closing went to another tab")
    }

    // MARK: The words

    /// Typing goes on through every pose: the words, the keyboard and the cursor in the middle of a
    /// word all stay. Each fold comes well inside the 800 ms before a note saves itself.
    func testTypingGoesOnThroughEveryPose() {
        let store = "fold-\(UUID().uuidString).db"
        var app = open("closed,open,upright,closed", [], store: store)
        let good = app.buttons["B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30))
        good.tap()
        let note = app.textFields["day-note"].exists ? app.textFields["day-note"] : app.textViews["day-note"]
        XCTAssertTrue(wait(10) { note.isEnabled })
        note.tap()
        XCTAssertTrue(wait(10) { self.keyboard(on: note) }, "the note never took the keyboard")
        note.typeText("by the rr")
        // The cursor goes back between the two r's, and "ive" is written there a letter a pose.
        app.buttons["stage-back"].tap()
        fold(app, to: "open")
        picture("typing-open")
        XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "opened, the keyboard went")
        XCTAssertEqual(note.value as? String, "by the rr", "opened, the words changed")
        app.typeText("i")
        XCTAssertEqual(note.value as? String, "by the rir", "opened, the cursor was not where it was")
        fold(app, to: "upright")
        picture("typing-upright")
        XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "turned upright, the keyboard went")
        app.typeText("v")
        XCTAssertEqual(note.value as? String, "by the rivr", "turned upright, the cursor was not where it was")
        fold(app, to: "closed")
        picture("typing-closed")
        XCTAssertTrue(isShowing(app, tab: "Today"))
        XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "closed, the keyboard went")
        app.typeText("e")
        XCTAssertEqual(note.value as? String, "by the river", "closed, the cursor was not where it was")
        // Killed at once, inside the wait to save: what the last fold saved is there at least.
        app.terminate()

        app = open("closed", [], store: store)
        let kept = app.textFields["day-note"].exists ? app.textFields["day-note"] : app.textViews["day-note"]
        XCTAssertTrue(wait(20) { (kept.value as? String)?.hasPrefix("by the riv") == true }, "after a relaunch the note is \(String(describing: kept.value))")
    }

    /// A past day, opened from the calendar and typed on, is still that day opened, and today is not
    /// touched. After a relaunch there is one note, on the day it was written for.
    func testAPastDaysWordsStayOnThatDay() {
        let store = "fold-\(UUID().uuidString).db"
        // The twentieth, so the third is behind it whenever this runs.
        let day = ["-KairoToday", "2026-06-20"]
        var app = open("closed,open,closed", day + ["-KairoTab", "year", "-KairoOpen", "day"], store: store)
        let good = app.buttons["B, Good"].firstMatch
        XCTAssertTrue(good.waitForExistence(timeout: 30), "the past day never opened")
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        good.tap()
        let note = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        XCTAssertTrue(wait(10) { note.isEnabled })
        note.tap()
        XCTAssertTrue(wait(10) { self.keyboard(on: note) })
        note.typeText("the third")
        fold(app, to: "open")
        picture("past-open")
        XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "opened, the keyboard went")
        XCTAssertEqual(note.value as? String, "the third")
        XCTAssertTrue(app.buttons["Back to today"].exists, "opened, it is today")
        app.typeText(" day")
        fold(app, to: "closed")
        picture("past-closed")
        XCTAssertTrue(app.buttons["Done"].firstMatch.waitForExistence(timeout: 10), "closed, the day is not open")
        XCTAssertTrue(wait(8) { note.exists && note.value as? String == "the third day" }, "closed, the words are \(String(describing: note.value))")
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        app.terminate()

        app = open("closed", day + ["-KairoTab", "journal"], store: store)
        let written = app.buttons.matching(NSPredicate(format: "label CONTAINS 'the third day'"))
        XCTAssertTrue(written.firstMatch.waitForExistence(timeout: 20), "after a relaunch the note is gone")
        XCTAssertEqual(written.count, 1)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label CONTAINS ', mood '")).count, 1, "another day was changed too")
    }

    /// June 17, a day that already holds a shift, the gym and a call home, is written on with part of the
    /// words selected while the phone opens, turns and closes: the day, the tab, the words, what is
    /// selected and the keyboard stay, and typing goes on where it was. Nothing is there twice after a
    /// relaunch, and today is as it was.
    func testAFullDayIsWrittenOnThroughEveryPose() {
        let store = "fold-\(UUID().uuidString).db"
        let june = ["-KairoToday", "2026-06-20", "-KairoFixture", "june"]
        var app = open("closed,open,upright,open,closed", june + ["-KairoTab", "year", "-KairoOpen", "2026-06-17"], store: store)
        let note = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        XCTAssertTrue(wait(30) { note.exists && note.isEnabled }, "June 17 never opened")
        note.tap()
        XCTAssertTrue(wait(10) { self.keyboard(on: note) })
        note.typeText("Evening wlak")
        // The last four letters are wrong, and selected as the phone opens.
        for _ in 0..<4 { app.buttons["stage-select"].tap() }
        fold(app, to: "open")
        picture("june-open")
        XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "opened, the keyboard went")
        XCTAssertTrue(app.buttons["Back to today"].exists, "opened, it is another day")
        app.typeText("walk")
        XCTAssertEqual(note.value as? String, "Evening walk", "opened, what was selected was not")
        for pose in ["upright", "open", "closed"] {
            fold(app, to: pose)
            picture("june-\(pose)-again")
            XCTAssertTrue(wait(8) { note.exists && self.keyboard(on: note) }, "\(pose), the keyboard went")
            XCTAssertEqual(note.value as? String, "Evening walk", "\(pose), the words changed")
        }
        // The keyboard put away: the words are kept, and the day is still open.
        app.buttons["Done"].firstMatch.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        XCTAssertEqual(note.value as? String, "Evening walk")
        app.terminate()

        // Opened, where the whole of the day is on its page and nothing has to be scrolled to.
        app = open("open,closed", june + ["-KairoTab", "journal"], store: store)
        let written = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Evening walk'"))
        XCTAssertTrue(written.firstMatch.waitForExistence(timeout: 20), "after a relaunch the note is gone")
        XCTAssertEqual(written.count, 1)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Dinner with friends.'")).firstMatch.exists, "today's note changed")
        written.firstMatch.tap()
        for title in ["Shift", "Gym", "Call home"] {
            XCTAssertTrue(app.buttons[title].firstMatch.waitForExistence(timeout: 10), "\(title) is gone")
            XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@", title)).count, 1)
        }
    }

    /// A reminder half typed stays half typed, and is added once.
    func testAHalfTypedReminderIsAddedOnce() {
        let app = open("closed,open,closed", [])
        let field = app.descendants(matching: .any).matching(identifier: "new-reminder").firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30))
        field.tap()
        XCTAssertTrue(wait(10) { self.keyboard(on: field) })
        field.typeText("Call")
        fold(app, to: "open")
        XCTAssertTrue(wait(8) { field.exists && self.keyboard(on: field) }, "opened, the keyboard went")
        app.typeText(" Mom\n")
        XCTAssertTrue(app.buttons["Call Mom"].firstMatch.waitForExistence(timeout: 10))
        fold(app, to: "closed")
        XCTAssertTrue(app.buttons["Call Mom"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == 'Call Mom'")).count, 1)
    }

    /// What is open over the calendar, and Settings, stays open.
    func testSheetsStayOpen() {
        let year = Calendar(identifier: .gregorian).component(.year, from: Date())
        for (page, seen) in [("settings", "Settings"), ("yourYear", "\(year)"), ("share", "Share \(year)")] {
            let app = open("closed,open,closed", Self.demo + ["-KairoTab", "year", "-KairoOpen", page])
            let bar = app.navigationBars.matching(NSPredicate(format: "identifier ==[c] %@", seen)).firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 30), "\(page) never opened: \(app.navigationBars.allElementsBoundByIndex.map(\.identifier))")
            for pose in ["open", "closed"] {
                fold(app, to: pose)
                RunLoop.current.run(until: Date().addingTimeInterval(1.5))
                XCTAssertTrue(bar.exists, "\(page) closed when the phone went to \(pose)")
            }
            app.terminate()
        }
    }
}
