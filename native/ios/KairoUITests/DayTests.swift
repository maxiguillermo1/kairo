import XCTest

/// The first thing Kairo is for: give today a mood and a note, and find them again.
final class DayTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(store: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", store]
        app.launch()
        return app
    }

    private func waitUntil(_ what: String, timeout: TimeInterval = 10, _ condition: @escaping () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        // What was on the screen instead goes to the log, line by line, so a failure in CI can be
        // read without the result bundle.
        for line in XCUIApplication().debugDescription.split(separator: "\n").prefix(160) {
            print("SCREEN: \(line)")
        }
        XCTFail("waited \(Int(timeout)) s for: \(what)")
    }

    func testAMoodAndANoteAreKeptAndShownAgainAfterTheAppCloses() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)

        let good = app.buttons["Mood B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30), "Today never showed its mood buttons")
        XCTAssertFalse(good.isSelected)
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        let note = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        note.tap()
        note.typeText("Walked by the river")
        app.buttons["Done"].firstMatch.tap()

        app.tabBars.buttons["Journal"].tap()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Walked by the river")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the journal never showed the note")

        app.tabBars.buttons["Year"].tap()
        // The month's heading counts the day, and the day's own cell holds its mood.
        let monthAndYear = Date().formatted(.dateTime.month(.wide)) + " " + String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        let thisMonth = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", monthAndYear)).firstMatch
        XCTAssertTrue(thisMonth.waitForExistence(timeout: 10), "the year map never showed this month's heading, \(monthAndYear)")
        waitUntil("this month to count one day with a mood") { ((thisMonth.value as? String) ?? "").hasPrefix("1 of ") }
        let cell = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "mood B, Good, today")).firstMatch
        XCTAssertTrue(cell.exists, "the year map did not color today")

        app.terminate()
        app = launch(store: store)
        let goodAgain = app.buttons["Mood B, Good"]
        XCTAssertTrue(goodAgain.waitForExistence(timeout: 30))
        waitUntil("the mood to come back after a relaunch") { goodAgain.isSelected }
        let noteAgain = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        waitUntil("the note to come back after a relaunch") { (noteAgain.value as? String) == "Walked by the river" }
    }

    func testAHabitIsCheckedOffAndStillDoneAfterTheAppCloses() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let workout = app.buttons["Workout"]
        XCTAssertTrue(workout.waitForExistence(timeout: 30), "Today never showed its habits")
        XCTAssertEqual(workout.value as? String, "Not done")
        workout.tap()
        waitUntil("the habit to show as done") { (workout.value as? String) == "Done" }

        app.terminate()
        app = launch(store: store)
        let again = app.buttons["Workout"]
        XCTAssertTrue(again.waitForExistence(timeout: 30))
        waitUntil("the habit to still be done after a relaunch") { (again.value as? String) == "Done" }
    }

    func testAReminderIsAddedMarkedDoneAndKept() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let field = app.descendants(matching: .any).matching(identifier: "new-reminder").firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30), "Today never showed its reminders")
        field.tap()
        field.typeText("Call the bank\n")
        let rows = app.buttons.matching(identifier: "Call the bank")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "the reminder never showed")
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
        XCTAssertTrue(kept.firstMatch.waitForExistence(timeout: 30))
        XCTAssertEqual(kept.count, 1, "one reminder came back as \(kept.count) rows")
        let again = kept.firstMatch
        waitUntil("the reminder to still be done after a relaunch") { (again.value as? String) == "Done" }
    }

    func testAReminderIsGivenATimeOfDayAndKeepsIt() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let field = app.descendants(matching: .any).matching(identifier: "new-reminder").firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30), "Today never showed its reminders")
        field.tap()
        field.typeText("Call the bank\n")
        let row = app.buttons.matching(identifier: "Call the bank").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the reminder never showed")
        XCTAssertEqual(row.value as? String, "Not done")

        row.press(forDuration: 1.2)
        let setTime = app.buttons["Set a Time"]
        XCTAssertTrue(setTime.waitForExistence(timeout: 10), "holding a reminder did not offer a time")
        setTime.tap()
        let save = app.buttons["Save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "the time sheet did not open")
        // The sheet opens at nine in the morning.
        save.tap()
        waitUntil("the reminder to show its time") { ((row.value as? String) ?? "").contains("9:00") }
        XCTAssertTrue(((row.value as? String) ?? "").hasPrefix("Not done"), "setting a time marked the reminder done")

        app.terminate()
        app = launch(store: store)
        let again = app.buttons.matching(identifier: "Call the bank").firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 30))
        waitUntil("the time to still be there after a relaunch") { ((again.value as? String) ?? "").contains("9:00") }
    }

    func testClearAllDataRemovesTheDayAfterAsking() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = app.buttons["Mood B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30))
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.buttons["Settings"].tap()
        let clear = app.buttons["Clear All Data"]
        XCTAssertTrue(clear.waitForExistence(timeout: 10))
        clear.tap()
        let confirm = app.buttons["Clear Everything"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "Clear All Data did not ask first")
        confirm.tap()
        waitUntil("the day to be empty again") { good.exists && !good.isSelected }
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
        XCTAssertTrue(settings.waitForExistence(timeout: 30))
        settings.tap()
        let bringIn = app.buttons["Bring In a Kairo Export"]
        XCTAssertTrue(bringIn.waitForExistence(timeout: 10))
        bringIn.tap()

        let alert = app.alerts["Export read in"]
        XCTAssertTrue(alert.waitForExistence(timeout: 20), "the export was not read in")
        let said = alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(said.contains("Added 3 days, 2 habit check-offs and 3 reminders."), said)
        XCTAssertTrue(said.contains("1 goal stayed in the file."), said)
        alert.buttons["OK"].tap()
        app.buttons["Done"].firstMatch.tap()

        app.tabBars.buttons["Journal"].tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Walked by the river")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "a day from the export is not in the journal")
    }

    func testVoiceOverReachesEachDayOfTheYearMapAndOpensIt() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = app.buttons["Mood B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30))
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.tabBars.buttons["Year"].tap()
        // Today's cell says its date, its mood and that it is today. Every other day of the month is
        // there too, so the month is more than one picture.
        let today = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "mood B, Good, today")).firstMatch
        XCTAssertTrue(today.waitForExistence(timeout: 15), "VoiceOver cannot reach today on the year map")
        // Every day of this month up to today is its own button, and no day after today is one:
        // a day still to come cannot be opened.
        let gregorian = Calendar(identifier: .gregorian)
        let month = Date().formatted(.dateTime.month(.wide))
        let thisMonth = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", ", \(month) "))
        XCTAssertEqual(thisMonth.count, gregorian.component(.day, from: Date()), "this month's days are not each reachable, or a day to come is")

        today.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "opening today from the year map did not show the day")
        waitUntil("the opened day to show its mood") { app.buttons["Mood B, Good"].firstMatch.isSelected }
    }

    func testANoteStillBeingTypedIsKeptWhenTheAppIsClosed() {
        let store = "uitest-\(UUID().uuidString).db"
        var app = launch(store: store)
        let good = app.buttons["Mood B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30))
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        let note = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        waitUntil("the note to open once the day has a mood") { note.isEnabled }
        note.tap()
        note.typeText("walked home")
        // No Done and no tap elsewhere: the keyboard is still up when the app is left and closed.
        XCUIDevice.shared.press(.home)
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        app.terminate()

        app = launch(store: store)
        let again = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 30))
        waitUntil("the unfinished note to be there after the app was closed") { (again.value as? String) == "walked home" }
    }

    func testRemovingADaysMoodAsksFirst() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let good = app.buttons["Mood B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30))
        good.tap()
        waitUntil("the picked mood to show as chosen") { good.isSelected }

        app.buttons["More for this day"].tap()
        let remove = app.buttons["Remove Mood and Note"]
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        remove.tap()
        // Nothing is removed until the person says so a second time.
        let confirm = app.buttons["Remove"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "removing a day did not ask first")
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
        XCTAssertTrue(heading.waitForExistence(timeout: 30), "no month is named \(monthAndYear) when the phone uses another calendar")
    }

    func testANoteWaitsForAMood() {
        let app = launch(store: "uitest-\(UUID().uuidString).db")
        let note = app.descendants(matching: .any).matching(identifier: "day-note").firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 30))
        XCTAssertFalse(note.isEnabled, "a day with no mood let its note be typed")
        app.buttons["Mood A+, Best day"].tap()
        waitUntil("the note to open once the day has a mood") { note.isEnabled }
    }
}
