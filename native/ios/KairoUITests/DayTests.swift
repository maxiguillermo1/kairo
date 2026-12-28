import XCTest

/// The first thing Kairo is for: give today a mood and a note, and find them again.
/// On the main actor, where XCUITest's types live.
@MainActor
final class DayTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func launch(store: String, _ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", store] + arguments
        app.launch()
        return app
    }

    /// What is on the screen goes to the log, line by line, so a failure in CI can be read without
    /// the result bundle.
    private func printScreen() {
        // A sheet is the last thing in the description, after the screen under it, so the end is
        // printed as well as the start: 200 lines from the top once showed Today and none of Settings.
        let lines = XCUIApplication().debugDescription.split(separator: "\n")
        for line in lines.prefix(200) { print("SCREEN: \(line)") }
        if lines.count > 200 {
            print("SCREEN: ... \(max(0, lines.count - 360)) lines left out ...")
            for line in lines.dropFirst(200).suffix(160) { print("SCREEN: \(line)") }
        }
    }

    /// Taps a text field until it has the keyboard: a tap during a layout pass can land before the
    /// field takes focus, and typing then fails.
    private func focus(_ field: XCUIElement, line: UInt = #line) {
        // A slow Simulator can take longer than one wait to hand over the keyboard, so a tap is
        // repeated only when the field still has none.
        for attempt in 1...3 {
            if (field.value(forKey: "hasKeyboardFocus") as? Bool) == true { return }
            field.tap()
            let focused = expectation(for: NSPredicate(format: "hasKeyboardFocus == true"), evaluatedWith: field)
            if XCTWaiter().wait(for: [focused], timeout: 8) == .completed { return }
            // Said each time, so how often a tap leaves the field without the keyboard can be counted.
            // Why it happens is not known.
            print("TOUCH again | keyboard | tap \(attempt) left the field without the keyboard after 8 seconds")
        }
        if (field.value(forKey: "hasKeyboardFocus") as? Bool) == true { return }
        printScreen()
        XCTFail("the field never took the keyboard", line: line)
    }

    /// A grade's segment in the day's mood control (the system's segmented control, whose
    /// segments are named by their letters).
    private func mood(_ app: XCUIApplication, _ letter: String) -> XCUIElement {
        app.segmentedControls["mood"].buttons[letter]
    }

    /// Waits for `element`, and on failure says what was there instead. A day is a list, which makes
    /// only the rows on screen, so after a short wait it scrolls the list down to find one below.
    private func expect(_ element: XCUIElement, within timeout: TimeInterval, _ message: String = "", line: UInt = #line) {
        if element.waitForExistence(timeout: min(timeout, 3)) { return }
        let deadline = Date().addingTimeInterval(max(0, timeout - 3))
        var swipes = 0
        while Date() < deadline {
            // The list in front: with Settings open, the first list is the day's, under the sheet.
            let lists = XCUIApplication().collectionViews.allElementsBoundByIndex
            if swipes < 8 {
                if let list = lists.last(where: \.isHittable) {
                    list.swipeUp(velocity: .slow)
                } else {
                    // Neither list said it could be touched while Settings was open (run 52019912701),
                    // so nothing was scrolled and a row below the first screenful was never found.
                    // A finger on the screen scrolls whatever is in front.
                    XCUIApplication().swipeUp(velocity: .slow)
                }
                swipes += 1
            }
            if element.waitForExistence(timeout: 1.5) { return }
        }
        printScreen()
        XCTFail(message.isEmpty ? "\(element) never showed" : message, line: line)
    }

    private func waitUntil(_ what: String, timeout: TimeInterval = 10, _ condition: @escaping () -> Bool) {
        // Seconds and looks both: a CI Mac can stall for ten seconds inside one look, and a habit was
        // called undone while the screen it then printed showed it done (run 51467194050; the same
        // test once took 128 s and passed, run 51270706645).
        let deadline = Date().addingTimeInterval(timeout)
        var looks = 0
        while Date() < deadline || looks < 20 {
            if condition() { return }
            looks += 1
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        printScreen()
        XCTFail("waited \(Int(timeout)) s and \(looks) looks for: \(what)")
    }

    func testAMoodAndANoteAreKeptAndShownAgainAfterTheAppCloses() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)

        let good = mood(app, "B")
        expect(good, within: 30, "Today never showed its mood buttons")
        XCTAssertFalse(good.isSelected)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        let note = app.textFields["day-note"]
        expect(note, within: 5)
        note.tap()
        note.typeText("Walked by the river")
        app.buttons["Done"].firstMatch.tap()

        app.tabBars.buttons["Journal"].tap()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Walked by the river")).firstMatch
        expect(row, within: 10, "the journal never showed the note")

        app.tabBars.buttons["Year"].tap()
        // The month's heading counts the day, and the day's own cell holds its mood.
        let monthAndYear = Date().formatted(.dateTime.month(.wide)) + " " + String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        let thisMonth = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", monthAndYear)).firstMatch
        expect(thisMonth, within: 10, "the year map never showed this month's heading, \(monthAndYear)")
        waitUntil("this month to count one day with a mood") { ((thisMonth.value as? String) ?? "").hasPrefix("1 of ") }
        let cell = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "mood B, Good, today")).firstMatch
        XCTAssertTrue(cell.exists, "the year map did not color today")

        app.terminate()
        app = launch(store: store)
        let goodAgain = mood(app, "B")
        expect(goodAgain, within: 30)
        waitUntil("the mood to come back after a relaunch") { goodAgain.isSelected }
        let noteAgain = app.textFields["day-note"]
        waitUntil("the note to come back after a relaunch") { (noteAgain.value as? String) == "Walked by the river" }
    }

    /// The file with every day in it is ruined between two launches: the days come back from the copy
    /// Kairo made on the way out, and the person is told.
    func testDaysComeBackWhenTheStoreIsDamaged() {
        let app = launch(store: "damage-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 30, "Today never showed its mood buttons")
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        XCUIDevice.shared.press(.home)
        sleep(4)
        app.terminate()
        app.launchArguments += ["-KairoDamage", "YES"]
        app.launch()
        let told = app.alerts.firstMatch
        expect(told, within: 40, "nothing said the file had been damaged")
        XCTAssertTrue(told.staticTexts.allElementsBoundByIndex.contains { $0.label.contains("its own copy from") }, told.debugDescription)
        told.buttons.firstMatch.tap()
        waitUntil("the mood to come back from the copy") { good.isSelected }
    }

    /// Prototype Mode (Settings): Kairo shows a made-up person's years from a store of its own, and
    /// the person's own days are as they were when it is turned off again.
    func testPrototypeModeShowsYearsAndLeavesMyDaysAlone() {
        // In October, so the made-up year has over a hundred days whenever this runs.
        let app = launch(store: "mine-\(UUID().uuidString).db", ["-KairoToday", "2026-10-15"])
        let good = mood(app, "B")
        expect(good, within: 30, "Today never showed its mood buttons")
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        // Each day of the year that has a mood ("..., mood B, Good"), and none that has not ("..., no mood").
        let moods = app.buttons.matching(NSPredicate(format: "label CONTAINS ', mood '"))

        // Turning it on or off makes every screen again over the other store, which closes Settings.
        func flipPrototype() {
            app.buttons["Settings"].tap()
            let toggle = app.switches["Prototype Mode"]
            if !toggle.waitForExistence(timeout: 5) { app.swipeUp() }
            expect(toggle, within: 10, "Settings does not offer Prototype Mode")
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            expect(good, within: 40, "Today did not come back after the switch")
        }

        flipPrototype()
        app.tabBars.buttons["Year"].tap()
        waitUntil("the made-up person's year to show", timeout: 40) { moods.count > 100 }

        app.tabBars.buttons["Today"].tap()
        flipPrototype()
        waitUntil("my own mood to be there again") { good.isSelected }
        app.tabBars.buttons["Year"].tap()
        waitUntil("the year to hold only my one day again", timeout: 20) { moods.count == 1 }
    }

    /// Prototype Mode leaves the widgets alone. They draw from one file, which is the person's: with
    /// Prototype Mode on it still holds their month (one day with a mood here), not the made-up
    /// person's, and it holds the same after the switch back. Before 2026-12-27 the made-up month
    /// was written into it.
    func testPrototypeModeLeavesTheWidgetsWithMyOwnMonth() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "widgets-\(UUID().uuidString).db", "-KairoProbe", "YES", "-KairoToday", "2026-10-15"]
        app.launch()
        let good = mood(app, "B")
        expect(good, within: 30, "Today never showed its mood buttons")
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        /// What Settings says the widgets hold. Settings is opened for it and closed again.
        func held() -> String {
            app.buttons["Settings"].tap()
            let probe = app.staticTexts["widget-probe"]
            expect(probe, within: 15, "Settings does not say what the widgets hold")
            let words = probe.label
            app.buttons["Done"].tap()
            expect(good, within: 15, "Settings did not close")
            return words
        }
        func flipPrototype() {
            app.buttons["Settings"].tap()
            let toggle = app.switches["Prototype Mode"]
            expect(toggle, within: 15, "Settings does not offer Prototype Mode")
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            expect(good, within: 40, "Today did not come back after the switch")
        }
        let mine = "Widgets hold 1 days with a mood"
        waitUntil("the widgets to hold my one day", timeout: 40) { held() == mine }

        flipPrototype()
        // The made-up person's year is read and on the screen before the widgets are looked at.
        app.tabBars.buttons["Year"].tap()
        let moods = app.buttons.matching(NSPredicate(format: "label CONTAINS ', mood '"))
        waitUntil("the made-up person's year to show", timeout: 40) { moods.count > 100 }
        app.tabBars.buttons["Today"].tap()
        XCTAssertEqual(held(), mine, "with Prototype Mode on, the widgets do not hold my own month")

        flipPrototype()
        waitUntil("my own mood to be there again") { good.isSelected }
        XCTAssertEqual(held(), mine, "back from Prototype Mode, the widgets do not hold my own month")
    }

    /// Kairo 2 Look (Settings): today's day in the year says how much it holds, and each thing kept
    /// or taken back changes it at once. VoiceOver is told.
    func testADayHoldsMoreAsItFillsInKairoTwo() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "two-\(UUID().uuidString).db", "-kairoTwo", "YES"]
        app.launch()
        let good = mood(app, "B")
        expect(good, within: 30, "Today never showed its mood buttons")
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        let cell = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "mood B, Good, today")).firstMatch
        func yearSays(_ value: String, _ why: String) {
            // Kairo 2 names its tabs in lowercase.
            app.tabBars.buttons["year"].tap()
            expect(cell, within: 15, "the year map did not color today")
            waitUntil(why) { (cell.value as? String ?? "") == value }
            app.tabBars.buttons["today"].tap()
        }
        yearSays("", "a day with only a mood to hold nothing more")
        let workout = app.buttons["Workout"]
        expect(workout, within: 10, "Today never showed its habits")
        workout.tap()
        waitUntil("the habit to show as done") { (workout.value as? String) == "Done" }
        yearSays("holds 1 more thing", "a habit done to shape the day")
        let water = app.buttons["Drink Water"]
        expect(water, within: 10, "Today has no Drink Water habit")
        water.tap()
        yearSays("holds 2 more things", "a second habit to add to the day")
        workout.tap()
        yearSays("holds 1 more thing", "a habit taken back to leave the day")
    }

    /// The new look has its own tabs, mood dots, header buttons and day sheet, so each is touched once:
    /// a mood and a note are kept, every place opens, a past day opens and closes, Settings opens.
    func testTheNewLookKeepsADayAndOpensEveryPlace() {
        let app = XCUIApplication()
        let store = "uitest-\(UUID().uuidString).db"
        app.launchArguments = ["-KairoStore", store, "-pagesLook", "YES"]
        app.launch()
        let good = app.buttons["B, Good"]
        expect(good, within: 30, "the new look never showed its moods")
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        let note = app.textFields["day-note"]
        focus(note)
        note.typeText("Walked by the river\n")

        app.buttons["Journal"].tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Walked by the river'")).firstMatch
        expect(row, within: 10, "the journal does not show today's note")
        row.tap()
        let done = app.buttons["Done"].firstMatch
        expect(done, within: 10, "a day tapped in the journal did not open")
        done.tap()
        waitUntil("the day to close") { !done.exists }

        app.buttons["Year"].tap()
        expect(app.buttons["Previous year"], within: 10, "Year never opened")
        app.buttons["Previous year"].tap()
        expect(app.buttons["Next year"], within: 10, "the arrow did not turn the year")

        app.buttons["Today"].tap()
        expect(app.buttons["Settings"], within: 10, "Today never came back")
        XCTAssertTrue(app.buttons["B, Good"].isSelected)
        app.buttons["Remove mood and note"].tap()
        expect(app.buttons["Remove"].firstMatch, within: 10, "clearing a day did not ask first")
        app.buttons["Remove"].firstMatch.tap()
        waitUntil("the mood to be gone") { !app.buttons["B, Good"].isSelected }
        app.buttons["Settings"].tap()
        expect(app.switches["New Look"], within: 20, "Settings never opened, or has no way back to the look before")
    }

    func testAHabitIsCheckedOffAndStillDoneAfterTheAppCloses() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let workout = app.buttons["Workout"]
        expect(workout, within: 30, "Today never showed its habits")
        XCTAssertEqual(workout.value as? String, "Not done")
        workout.tap()
        waitUntil("the habit to show as done") { (workout.value as? String) == "Done" }

        app.terminate()
        app = launch(store: store)
        let again = app.buttons["Workout"]
        expect(again, within: 30)
        waitUntil("the habit to still be done after a relaunch") { (again.value as? String) == "Done" }
    }

    func testAReminderIsAddedMarkedDoneAndKept() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let field = app.textFields["new-reminder"]
        expect(field, within: 30, "Today never showed its reminders")
        focus(field)
        field.typeText("Call the bank\n")
        let rows = app.buttons.matching(identifier: "Call the bank")
        expect(rows.firstMatch, within: 10, "the reminder never showed")
        // One reminder is one row VoiceOver can reach. Two means it was added twice or is read twice,
        // and the frames below say which.
        XCTAssertEqual(
            rows.count, 1,
            "one reminder showed as \(rows.count) rows: "
                + rows.allElementsBoundByIndex.map { "\($0.frame) \($0.value ?? "")" }.joined(separator: " | ")
        )
        let row = rows.firstMatch
        XCTAssertEqual(row.value as? String, "Not done")
        row.tap()
        waitUntil("the reminder to show as done") { (row.value as? String) == "Done" }

        app.terminate()
        app = launch(store: store)
        let kept = app.buttons.matching(identifier: "Call the bank")
        expect(kept.firstMatch, within: 30)
        XCTAssertEqual(kept.count, 1, "one reminder came back as \(kept.count) rows")
        let again = kept.firstMatch
        waitUntil("the reminder to still be done after a relaunch") { (again.value as? String) == "Done" }
    }

    func testAReminderIsGivenATimeOfDayAndKeepsIt() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let field = app.textFields["new-reminder"]
        expect(field, within: 30, "Today never showed its reminders")
        focus(field)
        field.typeText("Call the bank\n")
        let row = app.buttons.matching(identifier: "Call the bank").firstMatch
        expect(row, within: 10, "the reminder never showed")
        XCTAssertEqual(row.value as? String, "Not done")

        // A hold now and then ends as a tap, which marks the reminder done (seen in 3 of about 40
        // runs on CI). Whether that is the Simulator or the app is not known, and it has not been
        // tried on a phone. This test is about the time being kept, so it marks the reminder back and
        // holds again, up to three times, and says so each time: the run counts it.
        let setTime = app.buttons["Set a Time"]
        for attempt in 1...3 {
            row.press(forDuration: 1.5)
            if setTime.waitForExistence(timeout: 4) { break }
            let became = (row.value as? String) ?? "nothing"
            print("TOUCH again | reminder hold | hold \(attempt) of 1.5 seconds did not offer a time; the reminder reads \(became)")
            if became == "Done" {
                row.tap()
                waitUntil("the reminder to be not done again") { row.value as? String == "Not done" }
            }
        }
        expect(setTime, within: 6, "holding a reminder did not offer a time")
        setTime.tap()
        let save = app.buttons["Save"]
        expect(save, within: 10, "the time sheet did not open")
        // The sheet opens at nine in the morning.
        save.tap()
        waitUntil("the reminder to show its time") { ((row.value as? String) ?? "").contains("9:00") }
        XCTAssertTrue(((row.value as? String) ?? "").hasPrefix("Not done"), "setting a time marked the reminder done")

        app.terminate()
        app = launch(store: store)
        let again = app.buttons.matching(identifier: "Call the bank").firstMatch
        expect(again, within: 30)
        waitUntil("the time to still be there after a relaunch") { ((again.value as? String) ?? "").contains("9:00") }
    }

    func testClearAllDataRemovesTheDayAfterAsking() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.buttons["Settings"].tap()
        let clear = app.buttons["Clear All Data"]
        expect(clear, within: 10)
        clear.tap()
        let confirm = app.buttons["Clear Everything"]
        expect(confirm, within: 10, "Clear All Data did not ask first")
        confirm.tap()
        waitUntil("the day to be empty again") { good.exists && !good.isSelected }
    }

    /// Clear All Data leaves nothing of the earlier years on Today either: On This Day showed last
    /// year's moods from memory after the store was emptied (e/acc's review, 2026-12-16).
    func testClearAllDataLeavesNoEarlierYearOnToday() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoStore", "clear-years-\(UUID().uuidString).db"]
        app.launch()
        let year = Calendar(identifier: .gregorian).component(.year, from: Date())
        let lastYear = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS 'mood'", ", \(year - 1), ")).firstMatch
        expect(lastYear, within: 30, "today shows nothing of last year to begin with")

        app.buttons["Settings"].tap()
        let clear = app.buttons["Clear All Data"]
        expect(clear, within: 10)
        clear.tap()
        let confirm = app.buttons["Clear Everything"]
        expect(confirm, within: 10, "Clear All Data did not ask first")
        confirm.tap()
        let done = app.buttons["Done"]
        if done.waitForExistence(timeout: 3) { done.tap() }
        let good = mood(app, "B")
        expect(good, within: 10)
        waitUntil("today to be empty") { !good.isSelected && !self.mood(app, "A").isSelected && !self.mood(app, "A+").isSelected }
        waitUntil("last year's mood to be gone from Today") { !lastYear.exists }
    }

    func testTheOldAppsExportIsReadInAndItsDaysShowInTheJournal() throws {
        let file = try XCTUnwrap(
            Bundle(for: DayTests.self).url(forResource: "react-native-export", withExtension: "json"),
            "the export file is not in the test bundle"
        )
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "uitest-\(UUID().uuidString).db"]
        app.launchEnvironment["KAIRO_IMPORT_TEXT"] = try String(contentsOf: file, encoding: .utf8)
        app.launch()

        let settings = app.buttons["Settings"]
        expect(settings, within: 30)
        settings.tap()
        let bringIn = app.buttons["Bring In a Kairo Export"]
        expect(bringIn, within: 10)
        bringIn.tap()

        let alert = app.alerts["Export read in"]
        expect(alert, within: 20, "the export was not read in")
        let said = alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(said.contains("Added 3 days, 2 habit check-offs, 3 reminders and 1 goal."), said)
        alert.buttons["OK"].tap()
        app.buttons["Done"].firstMatch.tap()

        app.tabBars.buttons["Journal"].tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Walked by the river")).firstMatch
        expect(row, within: 10, "a day from the export is not in the journal")
    }

    /// Holding a day and dragging across the year only looks: letting go opens no day, so a
    /// look can't become an edit.
    func testPressAndDragAcrossTheYearOpensNothing() {
        let app = XCUIApplication()
        // Last year's September: every one of its days has passed whatever today's date is, so the
        // test holds in January too.
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoProbe", "YES", "-KairoStore", "scrub-\(UUID().uuidString).db"]
        app.launch()
        let year = app.tabBars.buttons["Year"]
        expect(year, within: 30)
        year.tap()
        app.buttons["Previous year"].tap()
        let from = app.buttons.matching(NSPredicate(format: "label CONTAINS ', September 1,'")).firstMatch
        let to = app.buttons.matching(NSPredicate(format: "label CONTAINS ', September 30,'")).firstMatch
        expect(from, within: 15, "September 1 is not on the year map")
        from.press(forDuration: 0.8, thenDragTo: to)
        sleep(1)
        XCTAssertFalse(app.buttons["More for this day"].exists, "letting go opened a day")
        XCTAssertFalse(mood(app, "B").exists, "letting go opened a day's editor")
        // The preview showed the days the finger crossed, from the first to the last.
        let looked = app.staticTexts["scrub-looked"]
        expect(looked, within: 5, "the year has no probe")
        let words = looked.label.split(separator: " ")
        XCTAssertEqual(words.count, 4, "the drag looked at no day: \(looked.label)")
        if words.count == 4 {
            XCTAssertGreaterThanOrEqual(Int(words[0]) ?? 0, 2, "the preview did not follow the finger: \(looked.label)")
            // The first day looked at is the first the finger reached once the hold became a
            // drag, so somewhere in the September it started in.
            XCTAssertTrue(words[1].contains("-09-"), "the preview did not start under the finger: \(looked.label)")
            XCTAssertTrue(words[2].hasSuffix("-09-30"), "the preview did not end under the finger: \(looked.label)")
            // Each day the finger reaches changes at most two months' drawings, the one it left and
            // the one it entered. The finger's moves between days change none.
            let days = Int(words[0]) ?? 0, draws = Int(words[3]) ?? .max
            XCTAssertLessThanOrEqual(draws, 2 * days + 4, "a drag across \(days) days redrew the months \(draws) times: \(looked.label)")
        }
    }

    /// Compact, and still easy to hit (Maxi, 2026-12-23): a one-line row is one touch target tall,
    /// no less and no more than a point or two over. The system's own padding had made them 52.
    func testARowIsOneTouchTargetTall() {
        let app = launch(store: "rows-\(UUID().uuidString).db")
        expect(app.textFields["day-note"], within: 30)
        for field in ["day-note", "new-reminder"] {
            let row = app.cells.containing(.textField, identifier: field).firstMatch
            expect(row, within: 10, "no row holds \(field)")
            XCTAssertGreaterThanOrEqual(row.frame.height, 43.5, "\(field)'s row is too short to hit")
            XCTAssertLessThanOrEqual(row.frame.height, 46, "\(field)'s row is taller than it needs to be")
        }
        // The field's words are 20 points of it; the rest of the row answers a finger too.
        let add = app.textFields["new-reminder"]
        app.cells.containing(.textField, identifier: "new-reminder").firstMatch
            .coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.2)).tap()
        waitUntil("the row's edge to give its field the keyboard") { (add.value(forKey: "hasKeyboardFocus") as? Bool) == true }
        // And the mark sits level with the words.
        let mark = app.images["plus.circle.fill"].firstMatch
        if mark.exists { XCTAssertEqual(mark.frame.midY, add.frame.midY, accuracy: 3, "the add mark is out of line with its words") }
    }

    /// The year is the product, so all of it is on the screen when Year opens: January clear of the
    /// bar above, December clear of the tabs below.
    func testTheWholeYearIsOnTheScreenWhenYearOpens() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoStore", "whole-\(UUID().uuidString).db"]
        app.launch()
        let tab = app.tabBars.buttons["Year"]
        expect(tab, within: 30)
        tab.tap()
        let year = String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        func heading(_ month: String) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "\(month) \(year)")).firstMatch
        }
        let january = heading("January"), december = heading("December")
        expect(january, within: 15, "January is not on the year")
        expect(december, within: 15, "December is not on the year")
        sleep(1)
        let bar = app.navigationBars.firstMatch.frame, tabs = app.tabBars.firstMatch.frame
        XCTAssertGreaterThanOrEqual(january.frame.minY, bar.maxY - 1, "January is under the bar")
        // A month's days are about as tall as a month is wide.
        XCTAssertLessThanOrEqual(december.frame.maxY + 100, tabs.minY + 8, "December's days are under the tabs")
    }

    /// Settings → Colors: the palette picked there is the one the year is drawn in, at once and
    /// after the app closes. Each of the five is offered.
    func testAPaletteChosenInSettingsIsTheOneTheYearDrawsAndItStays() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "palette-\(UUID().uuidString).db", "-KairoProbe", "YES"]
        app.launch()
        func choose(_ name: String) {
            let settings = app.buttons["Settings"]
            expect(settings, within: 30)
            settings.tap()
            openColors()
            let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
            expect(row, within: 10, "Settings offers no \(name) colors")
            row.tap()
            leaveColors()
        }
        func openColors() {
            let colors = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Colors'")).firstMatch
            expect(colors, within: 10, "Settings has no Colors")
            colors.tap()
            expect(app.navigationBars["Colors"], within: 10, "Colors did not open")
        }
        func leaveColors() {
            app.navigationBars["Colors"].buttons.firstMatch.tap()
            let done = app.navigationBars["Settings"].buttons["Done"]
            expect(done, within: 10, "going back from Colors did not show Settings")
            done.tap()
        }
        func yearDraws(_ raw: String, _ why: String) {
            app.tabBars.buttons["Year"].tap()
            expect(app.staticTexts["palette \(raw)"], within: 15, why)
            app.tabBars.buttons["Today"].tap()
        }
        let settings = app.buttons["Settings"]
        expect(settings, within: 30)
        settings.tap()
        openColors()
        for name in ["Kairo", "Solid", "Natural", "Nordic", "Clear"] {
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch.exists, "Settings does not offer \(name)")
        }
        leaveColors()

        choose("Nordic")
        yearDraws("nordic", "the year is not drawn in the colors just chosen")
        app.terminate()
        app.launch()
        yearDraws("nordic", "the chosen colors did not stay after the app closed")
        // Back to the first palette, so no later test or screenshot starts in Nordic.
        choose("Kairo")
        yearDraws("current", "the first palette did not come back")
    }

    /// With three years behind it, today shows the same day in each, nearest first, and a tap
    /// opens that day.
    func testOnThisDayShowsEachEarlierYearAndOpensIt() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "3", "-KairoStore", "years-\(UUID().uuidString).db"]
        app.launch()
        let year = Calendar(identifier: .gregorian).component(.year, from: Date())
        let earlier = (1...3).map { back in
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS 'mood'", ", \(year - back), ")).firstMatch
        }
        expect(earlier[0], within: 30, "today shows nothing of last year")
        XCTAssertTrue(earlier[1].exists && earlier[2].exists, "not every earlier year is shown")
        XCTAssertLessThan(earlier[0].frame.minX, earlier[2].frame.minX, "the nearest year is not first")
        earlier[2].tap()
        // The day's whole date, not the bare year that On This Day itself shows.
        let opened = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS ','", String(year - 3))).firstMatch
        expect(opened, within: 10, "a tap did not open that day")
    }

    /// Not a check: a slow, held drag across the year for the screen recording (`record-drag.sh`),
    /// so the preview above the finger can be looked at frame by frame. Skipped in ordinary runs.
    func testRecordedDragAcrossTheYear() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["KAIRO_RECORD"] != nil, "only for the recording")
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoStore", "record-\(UUID().uuidString).db"]
        app.launch()
        app.tabBars.buttons["Year"].tap()
        app.buttons["Previous year"].tap()
        func day(_ name: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", ", \(name),")).firstMatch
        }
        // Across a month boundary, slowly, then held, then fast, back the other way.
        let start = day("September 1")
        expect(start, within: 20, "the year map never showed")
        start.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
            forDuration: 0.6,
            thenDragTo: day("October 31").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
            withVelocity: .slow,
            thenHoldForDuration: 1.5
        )
        // The screen's left edge, and the first day of a month at the edge.
        day("October 1").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
            forDuration: 0.6,
            thenDragTo: day("July 1").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
            withVelocity: .fast,
            thenHoldForDuration: 1.5
        )
        XCTAssertFalse(app.buttons["More for this day"].exists, "letting go opened a day")
    }

    /// The year goes out as a picture through the system's share sheet, from the year view only.
    func testTheYearOpensTheShareSheetAsAPicture() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES", "-KairoStore", "share-\(UUID().uuidString).db"]
        app.launch()
        let year = app.tabBars.buttons["Year"]
        expect(year, within: 30)
        year.tap()
        // The bar is one arrow and the title until it is asked for more (Maxi, 2026-12-23).
        expect(app.buttons["Previous year"], within: 15)
        XCTAssertFalse(app.buttons["Next year"].exists, "an arrow to a year still to come")
        XCTAssertFalse(app.buttons["Share Year"].exists, "Share Year is in the bar, not the title's menu")
        let title = String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        let bar = app.navigationBars.firstMatch
        (bar.buttons[title].exists ? bar.buttons[title] : bar.staticTexts[title]).tap()
        let share = app.buttons["Share Year"]
        expect(share, within: 10, "the title's menu has no Share Year")
        share.tap()
        // The exact picture first, in either shape, then the system's sheet.
        let preview = app.descendants(matching: .any).matching(identifier: "share-preview").firstMatch
        expect(preview, within: 10, "Share Year shows no preview")
        app.buttons["Tall"].tap()
        waitUntil("the preview to turn tall") { preview.label.contains("tall picture") }
        app.buttons["Share"].tap()
        let sheet = app.otherElements["ActivityListView"]
        let saveImage = app.buttons["Save Image"]
        waitUntil("the share sheet to open with the year as an image", timeout: 20) {
            sheet.exists || saveImage.exists
        }
    }

    /// Export My Data makes a file that reads straight back in as everything already here.
    func testAnExportReadsBackInAsNothingNew() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "uitest-\(UUID().uuidString).db"]
        app.launchEnvironment["KAIRO_EXPORT_READ_BACK"] = "1"
        app.launch()
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.buttons["Settings"].tap()
        let export = app.buttons["Export My Data"]
        expect(export, within: 10)
        export.tap()
        let alert = app.alerts["Export read in"]
        expect(alert, within: 20, "the export did not read back in")
        let said = alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(said.contains("Everything in this file was already here."), said)
    }

    /// With the lock on, Kairo comes back sealed: the day can't be seen or tapped until the
    /// iPhone says it is the owner, and a refused unlock keeps it sealed.
    func testTheLockSealsKairoWhenItComesBack() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "lock-\(UUID().uuidString).db"]
        app.launchEnvironment["KAIRO_LOCK_ANSWERS"] = "yes,no"
        app.launch()
        let good = mood(app, "B")
        expect(good, within: 30)

        app.buttons["Settings"].tap()
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Lock with'")).firstMatch
        expect(toggle, within: 10)
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        waitUntil("the lock to be on once the iPhone said yes") { toggle.value as? String == "1" }
        app.buttons["Done"].firstMatch.tap()

        XCUIDevice.shared.press(.home)
        app.activate()
        let unlock = app.buttons["Unlock Kairo"]
        expect(unlock, within: 15, "Kairo came back without its lock")
        // The cover is opaque and on top, so nothing of the day can be seen or tapped.
        XCTAssertFalse(good.exists && good.isHittable, "the day could be reached under the lock")
        XCTAssertFalse(good.exists, "VoiceOver can read the day under the lock")
        unlock.tap()
        sleep(2)
        XCTAssertTrue(unlock.exists, "a refused unlock opened Kairo")
        XCTAssertFalse(good.exists && good.isHittable)
    }

    /// Turning the lock on takes the moods off the widgets, which draw outside the app where the
    /// lock's cover cannot reach.
    func testTheLockTakesTheMoodsOffTheWidgets() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "lock-widgets-\(UUID().uuidString).db", "-KairoProbe", "YES"]
        app.launchEnvironment["KAIRO_LOCK_ANSWERS"] = "yes"
        app.launch()
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        func held() -> String {
            app.buttons["Settings"].tap()
            let probe = app.staticTexts["widget-probe"]
            expect(probe, within: 15, "Settings does not say what the widgets hold")
            let words = probe.label
            app.buttons["Done"].firstMatch.tap()
            expect(good, within: 15, "Settings did not close")
            return words
        }
        waitUntil("the widgets to hold my one day", timeout: 40) { held() == "Widgets hold 1 days with a mood" }
        app.buttons["Settings"].tap()
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Lock with'")).firstMatch
        expect(toggle, within: 10)
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        waitUntil("the lock to be on once the iPhone said yes") { toggle.value as? String == "1" }
        app.buttons["Done"].firstMatch.tap()
        XCTAssertEqual(held(), "Widgets hold 0 days with a mood", "with the lock on, the widgets still hold moods")
    }

    /// A sheet left open when Kairo goes away is under the lock too: the app switcher's picture and
    /// the screen on return show the cover, not the sheet (e/acc's review, 2026-12-16).
    func testTheLockCoversASheetLeftOpen() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "lock-sheet-\(UUID().uuidString).db"]
        app.launchEnvironment["KAIRO_LOCK_ANSWERS"] = "yes,no"
        app.launch()
        expect(mood(app, "B"), within: 30)

        app.buttons["Settings"].tap()
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Lock with'")).firstMatch
        expect(toggle, within: 10)
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        waitUntil("the lock to be on once the iPhone said yes") { toggle.value as? String == "1" }

        // Settings stays open: it is a sheet, drawn above the app's own view.
        XCUIDevice.shared.press(.home)
        app.activate()
        let unlock = app.buttons["Unlock Kairo"]
        expect(unlock, within: 15, "Kairo came back without its lock")
        XCTAssertTrue(unlock.isHittable, "the lock is under the open sheet")
        XCTAssertFalse(toggle.exists && toggle.isHittable, "the open sheet could be reached under the lock")
        // Not hittable is what a finger meets. VoiceOver reads whatever is still in the accessibility
        // tree, covered or not, so the sheet must be out of it.
        XCTAssertFalse(toggle.exists, "VoiceOver can read the open sheet under the lock")
    }

    func testVoiceOverReachesEachDayOfTheYearMapAndOpensIt() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.tabBars.buttons["Year"].tap()
        // Today's cell says its date, its mood and that it is today. Every other day of the month is
        // there too, so the month is more than one picture.
        let today = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "mood B, Good, today")).firstMatch
        expect(today, within: 15, "VoiceOver cannot reach today on the year map")
        // Every day of this month up to today is its own button, and no day after today is one:
        // a day still to come cannot be opened.
        let gregorian = Calendar(identifier: .gregorian)
        let month = Date().formatted(.dateTime.month(.wide))
        let thisMonth = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", ", \(month) "))
        XCTAssertEqual(thisMonth.count, gregorian.component(.day, from: Date()), "this month's days are not each reachable, or a day to come is")

        today.tap()
        let done = app.buttons["Done"].firstMatch
        expect(done, within: 10, "opening today from the year map did not show the day")
        waitUntil("the opened day to show its mood") { self.mood(app, "B").firstMatch.isSelected }
    }

    func testANoteStillBeingTypedIsKeptWhenTheAppIsClosed() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        let note = app.textFields["day-note"]
        waitUntil("the note to open once the day has a mood") { note.isEnabled }
        note.tap()
        note.typeText("walked home")
        // No Done and no tap elsewhere: the keyboard is still up when the app is left and closed.
        XCUIDevice.shared.press(.home)
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        app.terminate()

        app = launch(store: store)
        let again = app.textFields["day-note"]
        expect(again, within: 30)
        waitUntil("the unfinished note to be there after the app was closed") { (again.value as? String) == "walked home" }
    }

    func testRemovingADaysMoodAsksFirst() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 30)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.buttons["More for this day"].tap()
        let remove = app.buttons["Remove Mood and Note"]
        expect(remove, within: 10)
        remove.tap()
        // Nothing is removed until the person says so a second time.
        let confirm = app.buttons["Remove"]
        expect(confirm, within: 10, "removing a day did not ask first")
        XCTAssertTrue(good.isSelected, "the mood went before the person confirmed")
        confirm.tap()
        waitUntil("the day to have no mood") { good.exists && !good.isSelected }
    }

    func testMonthsKeepTheirNamesWhenThePhoneUsesAnotherCalendar() {
        // The days are Gregorian whatever calendar the phone shows, so their months must be named
        // on that calendar too. Here the phone is set to the Islamic calendar.
        let app = XCUIApplication()
        app.launchArguments = [
            "-KairoStore", "uitest-\(UUID().uuidString).db", "-KairoTab", "year",
            "-AppleLocale", "en_US@calendar=islamic-civil",
        ]
        app.launch()
        var words = Date.FormatStyle.dateTime
        words.calendar = Calendar(identifier: .gregorian)
        words.locale = Locale(identifier: "en_US")
        let monthAndYear = Date().formatted(words.month(.wide)) + " " + String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        let heading = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", monthAndYear)).firstMatch
        expect(heading, within: 30, "no month is named \(monthAndYear) when the phone uses another calendar")
    }

    func testANoteWaitsForAMood() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let note = app.textFields["day-note"]
        expect(note, within: 30)
        XCTAssertFalse(note.isEnabled, "a day with no mood let its note be typed")
        mood(app, "A+").tap()
        waitUntil("the note to open once the day has a mood") { note.isEnabled }
    }

    /// The calendar's title is a menu: Year, Month or Week. Each shows its span, and the arrows
    /// move by it.
    func testTheCalendarTitleSwitchesBetweenYearMonthAndWeek() {
        let app = launch(store: "span-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 10)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.tabBars.buttons["Year"].tap()
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "en_US")
        let now = Date()
        let year = String(calendar.component(.year, from: now))
        let words = DateFormatter()
        words.calendar = calendar
        words.locale = calendar.locale
        words.dateFormat = "LLLL yyyy"
        let monthTitle = words.string(from: now)

        func choose(_ span: String, from title: String) {
            let bar = app.navigationBars.firstMatch
            let menu = bar.buttons[title].exists ? bar.buttons[title] : bar.staticTexts[title]
            expect(menu, within: 10, "the title \(title) is not there to tap")
            menu.tap()
            let item = app.buttons[span].firstMatch
            expect(item, within: 5, "the title menu has no \(span)")
            item.tap()
        }

        choose("Month", from: year)
        expect(app.navigationBars[monthTitle], within: 10, "Month did not show this month")

        choose("Week", from: monthTitle)
        // The one day this test gave a mood. Not found by ", today": run across midnight, the day
        // the mood was given is yesterday by the time the week shows (seen on CI at 00:0x UTC).
        let todayRow = app.buttons.matching(NSPredicate(format: "label CONTAINS 'mood B'")).firstMatch
        expect(todayRow, within: 10, "Week does not show the day with its mood")
        XCTAssertFalse(app.buttons["Next week"].exists, "a week of days still to come should not be a step away")

        app.buttons["Previous week"].tap()
        waitUntil("the week before, without today") { !todayRow.exists && app.buttons["Next week"].exists }
        app.buttons["Next week"].tap()
        expect(todayRow, within: 10, "stepping forward did not come back to this week")

        todayRow.tap()
        waitUntil("the day to open from the week") { self.mood(app, "B").firstMatch.isSelected && app.buttons["Done"].exists }
    }

    /// Tapping the average under the color key moves it from the year's to the month's to the
    /// week's and back, in place.
    func testTheAverageMovesFromYearToMonthToWeekWithATap() {
        let app = launch(store: "average-\(UUID().uuidString).db")
        let good = mood(app, "B")
        expect(good, within: 10)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }
        app.tabBars.buttons["Year"].tap()

        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "en_US")
        let now = Date()
        let year = String(calendar.component(.year, from: now))
        let month = calendar.monthSymbols[calendar.component(.month, from: now) - 1]
        func line(_ name: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "\(name) average, 80 percent")).firstMatch
        }

        let yearLine = line(year)
        expect(yearLine, within: 10, "the year's average is not under the key")
        yearLine.tap()
        expect(line(month), within: 5, "a tap did not move to the month's average")
        line(month).tap()
        expect(line("This week"), within: 5, "a second tap did not move to the week's average")
        line("This week").tap()
        expect(line(year), within: 5, "a third tap did not come back to the year's average")
    }

    /// A goal is added on Today, marked for today with a tap, and still there after the app closes.
    func testAGoalIsAddedShownUpForAndKept() {
        let store = "goal-\(UUID().uuidString).db"
        var app = launch(store: store)
        let field = app.textFields["new-goal"]
        expect(field, within: 30, "Today never showed its goals")
        focus(field)
        field.typeText("Stretch\n")
        let goal = app.buttons["Stretch"].firstMatch
        expect(goal, within: 10, "the goal never showed")
        XCTAssertTrue((goal.value as? String)?.hasPrefix("Not done today") == true, "\(String(describing: goal.value))")
        goal.tap()
        waitUntil("the goal to be done today") { (goal.value as? String)?.hasPrefix("Done today, 1 of 30 days") == true }

        app.terminate()
        app = launch(store: store)
        let again = app.buttons["Stretch"].firstMatch
        expect(again, within: 30, "the goal was gone after a relaunch")
        waitUntil("the day to be done after a relaunch") { (again.value as? String)?.hasPrefix("Done today") == true }
    }

    /// "Your year" opens a few sentences about the demo year, the habit its better days share among
    /// them, and closes again; the month's average is compared with the month before.
    func testYourYearSaysWhatTheDaysHoldUp() {
        let app = XCUIApplication()
        // Last year, whole whatever today's date is, so its highest month is there in January too.
        app.launchArguments = ["-KairoDemo", "YES", "-KairoDemoYears", "2", "-KairoStore", "pattern-\(UUID().uuidString).db"]
        app.launch()
        let year = app.tabBars.buttons["Year"]
        expect(year, within: 30)
        year.tap()
        app.buttons["Previous year"].tap()
        let yours = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Your 2'")).firstMatch
        expect(yours, within: 15, "the year has no Your year")
        yours.tap()
        let pattern = app.descendants(matching: .any).matching(identifier: "habit-pattern").firstMatch
        expect(pattern, within: 10, "Your year never named a habit")
        XCTAssertTrue(pattern.label.hasPrefix("Workout days averaged"), pattern.label)
        let highest = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'was your highest month, at '")).firstMatch
        expect(highest, within: 5, "a full demo year names no highest month")
        app.buttons["Done"].tap()
        waitUntil("Your year to close") { !pattern.exists }
        app.buttons["Next year"].tap()

        let average = app.buttons.matching(NSPredicate(format: "label CONTAINS ' average, '")).firstMatch
        expect(average, within: 5)
        average.tap()
        // The demo's month is compared with the full month before it.
        let month = app.buttons.matching(NSPredicate(format: "label CONTAINS 'last month'")).firstMatch
        expect(month, within: 5, "the month's average says nothing of last month")
    }
}
