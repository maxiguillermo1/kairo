import XCTest

/// Gate 5: Apple's own accessibility audit, the one Accessibility Inspector runs, on every screen
/// Kairo has, in light, in dark and at the largest text a person can choose. It checks contrast, how
/// big a thing is to touch, that text grows and is not cut off, and that everything has a name and
/// the right traits. Each finding prints as an `AUDIT` line, and one that is not a known exception
/// fails the test.
///
/// A person with VoiceOver on a phone finds things this cannot; `docs/ACCESSIBILITY.md` has that list.
@MainActor
final class AccessibilityTests: XCTestCase {
    override func setUp() async throws {
        // One run names every finding on the screen, not the first.
        continueAfterFailure = true
    }

    private enum Look: String, CaseIterable {
        case light, dark, largest

        var arguments: [String] {
            switch self {
            case .light: return ["-appearance", "light"]
            case .dark: return ["-appearance", "dark"]
            case .largest: return ["-appearance", "light", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
            }
        }
    }

    // MARK: The screens

    func testToday() { everyLook("Today", ["-KairoFullDay", "YES", "-KairoDemoYears", "2"]) }
    func testTodayBeforeAnything() { everyLook("First day", [], demo: false) }
    func testYear() { everyLook("Year", ["-KairoTab", "year"]) }
    func testMonth() { everyLook("Month", ["-KairoTab", "year", "-KairoSpan", "month"]) }
    func testWeek() { everyLook("Week", ["-KairoTab", "year", "-KairoSpan", "week"]) }
    func testJournal() { everyLook("Journal", ["-KairoTab", "journal"]) }
    func testADayOverTheYear() { everyLook("Day sheet", ["-KairoTab", "year", "-KairoOpen", "day"]) }
    func testSettings() { everyLook("Settings", ["-KairoOpen", "settings"]) }
    func testYourYear() { everyLook("Your year", ["-KairoTab", "year", "-KairoOpen", "yourYear", "-KairoDemoYears", "2"]) }
    func testShareYear() { everyLook("Share Year", ["-KairoTab", "year", "-KairoOpen", "share"]) }

    func testColors() {
        everyLook("Colors", ["-KairoOpen", "settings"]) { app in
            self.tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Colors'")).firstMatch, in: app)
        }
    }

    func testHabitChooser() {
        everyLook("Habit chooser", []) { app in
            self.tap(app.buttons["Choose which habits show"], in: app)
        }
    }

    func testReminderTime() {
        everyLook("Reminder time", ["-KairoFullDay", "YES"]) { app in
            let row = app.buttons["Water the plants before leaving"]
            self.find(row, in: app)
            row.press(forDuration: 1.2)
            self.tap(app.buttons["Set a Time"], in: app)
        }
    }

    /// The largest text turns the six grades into six large buttons, which do what the segments do.
    func testAMoodIsPickedAtTheLargestText() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoStore", "large-\(UUID().uuidString).db"] + Look.largest.arguments
        app.launch()
        let good = app.buttons["B, Good"]
        XCTAssertTrue(good.waitForExistence(timeout: 30), "there is no large B to pick")
        XCTAssertGreaterThanOrEqual(good.frame.height, 44)
        XCTAssertGreaterThanOrEqual(good.frame.width, 44)
        good.tap()
        let chosen = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: good)
        wait(for: [chosen], timeout: 20)
    }

    // MARK: The audit

    private func everyLook(_ screen: String, _ arguments: [String], demo: Bool = true, then open: (XCUIApplication) -> Void = { _ in }) {
        for look in Look.allCases {
            let app = XCUIApplication()
            app.launchArguments = (demo ? ["-KairoDemo", "YES"] : []) + ["-KairoPalette", "current", "-KairoStore", "audit-\(UUID().uuidString).db"] + look.arguments + arguments
            app.launch()
            XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 40), "\(screen) never opened in \(look.rawValue)")
            open(app)
            // What is still moving is audited as it is mid-move.
            RunLoop.current.run(until: Date().addingTimeInterval(1.5))
            audit(app, "\(screen), \(look.rawValue)")
            app.terminate()
        }
    }

    private func audit(_ app: XCUIApplication, _ screen: String) {
        // The system draws these and sets their sizes and contrast; what passes under them is blurred.
        let bars = [app.navigationBars.firstMatch, app.tabBars.firstMatch].filter(\.exists).map(\.frame)
        var found: [String] = []
        do {
            try app.performAccessibilityAudit { issue in
                let element = issue.element
                let frame = element?.frame ?? .zero
                let name = element.map { "\($0.elementType.rawValue) '\($0.label.prefix(60))' \(Int(frame.width))x\(Int(frame.height)) at \(Int(frame.minX)),\(Int(frame.minY))" } ?? "no element"
                let allowed = Self.exception(issue, frame: frame, label: element?.label ?? "", bars: bars)
                let line = "\(Self.name(of: issue.auditType)) | \(issue.compactDescription) | \(name)"
                print("AUDIT \(allowed.map { "allowed (\($0))" } ?? "FOUND") | \(screen) | \(line)")
                if allowed == nil { found.append(line) }
                return true
            }
        } catch {
            XCTFail("\(screen) could not be audited: \(error)")
        }
        XCTAssertTrue(found.isEmpty, "\(screen) has \(found.count): " + found.joined(separator: " ;; "))
    }

    /// Why a finding is not a fault here, or nil when it is one. Each names what a person has instead.
    private static func exception(_ issue: XCUIAccessibilityAuditIssue, frame: CGRect, label: String, bars: [CGRect]) -> String? {
        if bars.contains(where: { $0.intersects(frame) }), !frame.isEmpty {
            return "in or under a system bar"
        }
        // Twelve months on one screen make a day smaller than a finger. Month and Today's own month
        // show the same days large, and VoiceOver reaches each one here.
        if issue.auditType == .hitRegion, label.contains("mood") {
            return "a day of the year map"
        }
        return nil
    }

    private static func name(of type: XCUIAccessibilityAuditType) -> String {
        switch type {
        case .contrast: return "contrast"
        case .elementDetection: return "elementDetection"
        case .hitRegion: return "hitRegion"
        case .sufficientElementDescription: return "description"
        case .dynamicType: return "dynamicType"
        case .textClipped: return "textClipped"
        case .trait: return "trait"
        default: return "other \(type.rawValue)"
        }
    }

    // MARK: Getting there

    /// Scrolls the list in front until `element` is made.
    private func find(_ element: XCUIElement, in app: XCUIApplication, line: UInt = #line) {
        for _ in 0..<12 {
            if element.waitForExistence(timeout: 2), element.isHittable { return }
            app.collectionViews.allElementsBoundByIndex.last(where: \.isHittable)?.swipeUp(velocity: .slow)
        }
        XCTFail("\(element) never showed", line: line)
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication, line: UInt = #line) {
        find(element, in: app, line: line)
        element.tap()
    }
}
