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
    /// The largest look runs every kind on this same screen. In the other two, the check for text that
    /// is no element cannot get through 358 days before Apple's time limit (three tries, run 51525010047).
    func testYear() { everyLook("Year", ["-KairoTab", "year"], tooSlow: [.elementDetection]) }
    func testMonth() { everyLook("Month", ["-KairoTab", "year", "-KairoSpan", "month"]) }
    func testWeek() { everyLook("Week", ["-KairoTab", "year", "-KairoSpan", "week"]) }
    func testJournal() { everyLook("Journal", ["-KairoTab", "journal"]) }
    func testADayOverTheYear() { everyLook("Day sheet", ["-KairoTab", "year", "-KairoOpen", "day"]) { self.pullUp($0) } }
    func testSettings() { everyLook("Settings", ["-KairoOpen", "settings"]) }
    func testWelcome() {
        everyLook("Welcome", ["-KairoWelcome", "YES"], demo: false, opensOn: "Start")
    }

    func testEveningReminder() {
        everyLook("Evening reminder", ["-KairoOpen", "settings"], environment: ["KAIRO_NOTIFY_ANSWER": "yes"]) { app in
            let toggle = app.switches["Evening Reminder"]
            self.find(toggle, in: app)
            // What this audit needs is the rows that show once the reminder is on. Whether one tap
            // turns it on is EveningTests' to hold. Here a tap that did not take is shown and counted,
            // not hidden: once, the first launch's tap left no time showing and nothing said which of
            // the two had gone wrong (run 51878497661).
            let isOn = NSPredicate(format: "value == '1'")
            for attempt in 1...2 {
                toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
                let turned = XCTNSPredicateExpectation(predicate: isOn, object: toggle)
                if XCTWaiter().wait(for: [turned], timeout: 10) == .completed { break }
                self.printPicture(of: "evening tap \(attempt) missed")
                print("AUDIT retap | Evening reminder | tap \(attempt) left the switch off")
            }
            XCTAssertEqual(toggle.value as? String, "1", "two taps left the reminder off")
            if !app.datePickers.firstMatch.waitForExistence(timeout: 15) {
                self.printPicture(of: "evening on with no time")
                XCTFail("turned on, the reminder shows no time")
            }
        }
    }

    // Kairo 2 (Settings → Kairo 2 Look): the same audit on its paper, sheets and day shapes.
    func testKairoTwoToday() { everyLook("Kairo 2 today", ["-kairoTwo", "YES", "-KairoFullDay", "YES", "-KairoDemoMoments", "YES"]) }
    func testKairoTwoYear() { everyLook("Kairo 2 year", ["-kairoTwo", "YES", "-KairoDemoMoments", "YES", "-KairoTab", "year"], tooSlow: [.elementDetection]) }
    func testKairoTwoJournal() { everyLook("Kairo 2 journal", ["-kairoTwo", "YES", "-KairoTab", "journal"]) }
    func testKairoTwoADay() { everyLook("Kairo 2 day sheet", ["-kairoTwo", "YES", "-KairoTab", "year", "-KairoOpen", "day"]) { self.pullUp($0) } }

    // The new look, off in this build until asked for: its own header, dots, pill and rows.
    private static let pages = ["-pagesLook", "YES", "-KairoDemoMoments", "YES"]
    func testPagesToday() { everyLook("Pages today", Self.pages + ["-KairoFullDay", "YES"], opensOn: "Settings") }
    func testPagesYear() { everyLook("Pages year", Self.pages + ["-KairoTab", "year"], tooSlow: [.elementDetection], opensOn: "Previous year") }
    func testPagesMonth() { everyLook("Pages month", Self.pages + ["-KairoTab", "year", "-KairoSpan", "month"], opensOn: "Previous month") }
    func testPagesJournal() { everyLook("Pages journal", Self.pages + ["-KairoTab", "journal"], opensOn: "Journal") }
    func testPagesADay() { everyLook("Pages day sheet", Self.pages + ["-KairoTab", "year", "-KairoOpen", "day"], opensOn: "Done") { self.pullUpPage($0) } }

    func testYourYear() { everyLook("Your year", ["-KairoTab", "year", "-KairoOpen", "yourYear", "-KairoDemoYears", "2"]) { self.pullUp($0) } }
    func testShareYear() { everyLook("Share Year", ["-KairoTab", "year", "-KairoOpen", "share"]) }

    func testColors() {
        everyLook("Colors", ["-KairoOpen", "settings"]) { app in
            self.tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Colors'")).firstMatch, in: app)
        }
    }

    func testHabitChooser() {
        everyLook("Habit chooser", []) { app in
            self.tap(app.buttons["Choose which habits show"], in: app)
            self.pullUp(app)
        }
    }

    func testReminderTime() {
        everyLook("Reminder time", ["-KairoFullDay", "YES"]) { app in
            let row = app.buttons["Water the plants before leaving"]
            self.find(row, in: app)
            row.press(forDuration: 1.2)
            self.tap(app.buttons["Set a Time"], in: app)
            self.pullUp(app)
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

    private func everyLook(_ screen: String, _ arguments: [String], demo: Bool = true, environment: [String: String] = [:], tooSlow: XCUIAccessibilityAuditType = [], opensOn button: String? = nil, then open: (XCUIApplication) -> Void = { _ in }) {
        for look in Look.allCases {
            let app = XCUIApplication()
            app.launchArguments = (demo ? ["-KairoDemo", "YES"] : []) + ["-KairoPalette", "current", "-KairoStore", "audit-\(UUID().uuidString).db"] + look.arguments + arguments
            app.launchEnvironment = environment
            app.launch()
            let first = button.map { app.buttons[$0] } ?? app.navigationBars.firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 40), "\(screen) never opened in \(look.rawValue)")
            open(app)
            // What is still moving is audited as it is mid-move.
            RunLoop.current.run(until: Date().addingTimeInterval(1.5))
            audit(app, "\(screen), \(look.rawValue)", leavingOut: look == .largest ? [] : tooSlow)
            if look == .largest { everyTextIsLarge(app, screen) }
            app.terminate()
        }
    }

    private func audit(_ app: XCUIApplication, _ screen: String, leavingOut: XCUIAccessibilityAuditType) {
        // The system draws these and sets their sizes and contrast; what passes under them is blurred.
        let pill = app.descendants(matching: .any).matching(identifier: "pages-tabs").firstMatch
        let tabsInFront = Self.tabsInFront(app)
        let bars = (app.navigationBars.allElementsBoundByIndex + [app.tabBars.firstMatch]).filter(\.exists).map(\.frame)
            + (tabsInFront ? [Self.withFade(pill.frame)] : [])
        let picture = app.descendants(matching: .any).matching(identifier: "share-preview").firstMatch
        let place = Place(bars: bars, picture: picture.exists ? picture.frame : nil)
        var found: [String] = []
        // One kind at a time: all at once, the year's 358 days ran the audit out of time three times
        // over (run 51514089345).
        let kinds: [XCUIAccessibilityAuditType] = [.contrast, .elementDetection, .hitRegion, .sufficientElementDescription, .dynamicType, .textClipped, .trait]
        for kind in kinds where !leavingOut.contains(kind) { for attempt in 1...3 {
            do {
                try app.performAccessibilityAudit(for: kind) { issue in
                    let allowed = Self.exception(issue, in: place)
                    let kind = Self.name(of: issue.auditType)
                    if let allowed {
                        // Not described: each look at an element reads the whole screen again, and the
                        // year has hundreds (its audit took 19 minutes, run 51536486257).
                        print("AUDIT allowed (\(allowed)) | \(screen) | \(kind)\(issue.element == nil ? " | \(issue.detailedDescription.prefix(120))" : (issue.auditType == .textClipped ? " | \(Self.describe(issue))" : ""))")
                    } else {
                        let line = "\(kind) | \(issue.compactDescription) | \(Self.describe(issue))"
                        print("AUDIT FOUND | \(screen) | \(line)")
                        found.append(line)
                    }
                    return true
                }
                break
            } catch {
                // "Audit failed to complete in time" on a stalled CI Mac (run 51502838485).
                if attempt == 3 { XCTFail("\(screen) could not be audited for \(Self.name(of: kind)): \(error)") }
            }
        } }
        if !found.isEmpty { printPicture(of: screen) }
        XCTAssertTrue(found.isEmpty, "\(screen) has \(found.count): " + found.joined(separator: " ;; "))
    }

    /// Text that says it grows must be large at the largest size. Apple's check for this changes the
    /// size and looks again, and calls whatever the growth pushed off the screen "partially
    /// unsupported", so what it cannot see is measured here: the smallest style is 40 points there.
    private func everyTextIsLarge(_ app: XCUIApplication, _ screen: String) {
        // One read of the screen. Asking each text for its frame and its label read the whole screen
        // again each time, about forty reads for a day sheet's ten texts, each of the sheet and the
        // year's hundreds of days under it: one ran out of time on a slow CI Mac (run 51860797263).
        guard let whole = Self.read(app) else {
            XCTFail("\(screen) could not be read at the largest text")
            return
        }
        var all: [any XCUIElementSnapshot] = []
        var waiting: [any XCUIElementSnapshot] = [whole]
        while let next = waiting.popLast() {
            all.append(next)
            waiting.append(contentsOf: next.children.reversed())
        }
        func first(_ type: XCUIElement.ElementType) -> [CGRect] {
            all.first(where: { $0.elementType == type }).map { [$0.frame] } ?? []
        }
        let picture: [CGRect] = all.first(where: { $0.identifier == "share-preview" }).map { [$0.frame] } ?? []
        let bars: [CGRect] = all.filter { $0.elementType == .navigationBar }.map { $0.frame }
            + (Self.tabsInFront(app) ? all.filter { $0.identifier == "pages-tabs" }.map { Self.withFade($0.frame) } : [])
        let skip: [CGRect] = bars + first(.tabBar) + picture + first(.segmentedControl) + first(.pickerWheel)
        let texts = all.filter { $0.elementType == .staticText }
        // A read that came back without the screen's text would measure nothing and pass.
        XCTAssertFalse(texts.isEmpty, "\(screen): no text was read at the largest size, so none was measured")
        var clear = texts.filter { text in
            !text.label.isEmpty && !text.frame.isEmpty && whole.frame.contains(text.frame) && !skip.contains { $0.intersects(text.frame) }
        }
        if clear.isEmpty, !Self.nothingToMeasure.contains(screen) {
            // At this size a short sheet can have one text part way under its bar and the next past the
            // foot of the screen. How tall a text is does not depend on where it is, so then every text
            // is measured that is not itself in a bar or a wheel.
            clear = Self.ownTexts(in: whole)
        }
        var measured = 0
        for text in clear {
            let frame = text.frame
            measured += 1
            if frame.height < 30 {
                print("AUDIT FOUND | \(screen) | small | '\(text.label.prefix(60))' is \(Int(frame.height)) points tall at the largest text")
                XCTFail("\(screen): '\(text.label.prefix(60))' is \(Int(frame.height)) points tall at the largest text")
            }
        }
        print("AUDIT measured | \(screen) | \(measured) of \(texts.count) texts at the largest size")
        // A screen that measures none says nothing about its text. Two are meant to: the rest must
        // measure some, or the screen lost its text or this check lost its way to it.
        if measured == 0 {
            XCTAssertTrue(Self.nothingToMeasure.contains(screen), "\(screen): none of its \(texts.count) texts was measured at the largest size")
        } else {
            XCTAssertFalse(Self.nothingToMeasure.contains(screen), "\(screen) has text to measure now: take it off the list of screens that have none")
        }
    }

    /// Screens where every text is the system's own (a bar, the segments, a picker's wheel) or is in
    /// the picture that is shared, which has one size whatever the text size is.
    private static let nothingToMeasure: Set<String> = ["Share Year"]

    /// The app's own texts under `root`: not those inside something the system draws and sizes.
    private static func ownTexts(in root: any XCUIElementSnapshot) -> [any XCUIElementSnapshot] {
        let systems: Set<XCUIElement.ElementType> = [.navigationBar, .tabBar, .segmentedControl, .picker, .pickerWheel, .datePicker, .statusBar, .keyboard]
        if systems.contains(root.elementType) { return [] }
        let mine = root.elementType == .staticText && !root.label.isEmpty && !root.frame.isEmpty ? [root] : []
        return mine + root.children.flatMap { ownTexts(in: $0) }
    }

    /// The whole screen as one tree, read once. Three tries, as the audit has, for a stalled CI Mac.
    private static func read(_ app: XCUIApplication) -> (any XCUIElementSnapshot)? {
        for _ in 1...3 {
            if let whole = try? app.snapshot() { return whole }
        }
        return nil
    }

    /// Where on the screen the audit's own limits are.
    private struct Place {
        let bars: [CGRect]
        let picture: CGRect?
    }

    /// Why a finding is not a fault here, or nil when it is one. Each says what makes sure instead.
    private static func exception(_ issue: XCUIAccessibilityAuditIssue, in place: Place) -> String? {
        guard let element = issue.element else {
            // The numbers and weekday letters drawn in the month maps, whose days VoiceOver reaches as
            // buttons, and the screen behind a sheet. Nothing here says which, so they print.
            return "names no element"
        }
        // Twelve months on one screen make a day smaller than a finger. Month and Today's own month
        // show the same days large, and VoiceOver reaches each one here. First, because there are 358.
        if issue.auditType == .hitRegion, element.label.contains("mood") { return "a day of the year map" }
        let frame = element.frame
        if place.bars.contains(where: { $0.intersects(frame) }), !frame.isEmpty {
            return "in or under a system bar"
        }
        if let picture = place.picture, picture.intersects(frame) {
            return "inside the picture being shared, which is named as one image"
        }
        switch issue.auditType {
        case .hitRegion:
            if ["new-reminder", "new-goal", "day-note"].contains(element.identifier) {
                return "its whole row takes the tap; DayTests.testARowIsOneTouchTargetTall taps the edge"
            }
            if ![.button, .textField, .switch, .link, .cell, .segmentedControl, .stepper].contains(element.elementType) {
                return "not something to touch"
            }
        case .contrast:
            // The audit misreads text near see-through surfaces: black on white has failed it. So
            // the pixels decide, and only 4.5 to 1 excuses it.
            if let ratio = contrast(of: element), ratio >= 4.5 {
                return "measured \(String(format: "%.1f", ratio)) to 1 from its pixels"
            }
        case .dynamicType:
            if issue.compactDescription.contains("partially") { return "grown off the screen; everyTextIsLarge measures it" }
        default:
            break
        }
        return nil
    }

    private static func describe(_ issue: XCUIAccessibilityAuditIssue) -> String {
        guard let element = issue.element else { return "no element: \(issue.detailedDescription.prefix(120))" }
        let frame = element.frame
        var line = "\(element.elementType.rawValue) '\(element.label.prefix(60))' \(Int(frame.width))x\(Int(frame.height)) at \(Int(frame.minX)),\(Int(frame.minY))"
        if issue.auditType == .contrast, let ratio = contrast(of: element) { line += String(format: " measured %.1f", ratio) }
        return line
    }

    /// The contrast of an element as drawn: its most common color is the page, and its ink is the
    /// color furthest from that which still covers an eight-hundredth of it, so a stray edge pixel is not
    /// taken for the text.
    private static func contrast(of element: XCUIElement) -> Double? {
        guard element.exists, let image = element.screenshot().image.cgImage else { return nil }
        let width = image.width, height = image.height
        guard width > 0, height > 0 else { return nil }
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        // Colors in steps of eight, so a gradient under the text still has a most common color.
        var counts: [Int: Int] = [:]
        for pixel in stride(from: 0, to: bytes.count, by: 4) {
            counts[Int(bytes[pixel] >> 3) << 10 | Int(bytes[pixel + 1] >> 3) << 5 | Int(bytes[pixel + 2] >> 3), default: 0] += 1
        }
        func luminance(_ key: Int) -> Double {
            func linear(_ step: Int) -> Double {
                let c = (Double(step) * 8 + 4) / 255
                return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(key >> 10 & 31) + 0.7152 * linear(key >> 5 & 31) + 0.0722 * linear(key & 31)
        }
        guard let page = counts.max(by: { $0.value < $1.value })?.key else { return nil }
        let under = luminance(page), enough = max(2, width * height / 800)
        return counts.filter { $0.value >= enough }.keys.map { key in
            let over = luminance(key)
            return (max(over, under) + 0.05) / (min(over, under) + 0.05)
        }.max()
    }

    /// The screen a finding is on goes to the log, in the lines the screenshots use.
    private func printPicture(of screen: String) {
        guard let jpeg = XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.35) else { return }
        let name = "audit-" + screen.lowercased().map { $0.isLetter ? String($0) : "-" }.joined()
        print("SHOT-BEGIN \(name)\n\(jpeg.base64EncodedString(options: .lineLength76Characters))\nSHOT-END")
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

    /// A sheet at half height cuts off what grows, so each is judged at its full height, where a
    /// person who needs large text reads it.
    /// Under a sheet the tabs are still there to be found, and excuse nothing on the sheet.
    private static func tabsInFront(_ app: XCUIApplication) -> Bool {
        let journal = app.descendants(matching: .any).matching(identifier: "pages-tabs").buttons["Journal"].firstMatch
        return journal.exists && journal.isHittable
    }

    /// The new look's tabs are its own, and the page fades out over the points above them, as a
    /// system bar blurs what passes under it.
    private static func withFade(_ pill: CGRect) -> CGRect {
        CGRect(x: pill.minX, y: pill.minY - 64, width: pill.width, height: pill.height + 128)
    }

    /// The new look's day sheet has no bar, so it is pulled up by its header, in the middle of the
    /// screen at Done's height: at the largest text Done stands at the left edge, and a finger put
    /// beside it was off the screen (run 52093251521).
    private func pullUpPage(_ app: XCUIApplication) {
        let done = app.buttons["Done"].firstMatch
        let before = done.frame.minY
        let up = { done.frame.minY < before - app.frame.height * 0.2 }
        for _ in 0..<3 where !up() {
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width / 2, dy: done.frame.minY))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)))
            RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        }
        XCTAssertTrue(up(), "the day's sheet was not pulled up: Done was at \(Int(before)) and is at \(Int(done.frame.minY))")
    }

    private func pullUp(_ app: XCUIApplication) {
        for _ in 0..<3 {
            guard let bar = app.navigationBars.allElementsBoundByIndex.last(where: \.isHittable), bar.frame.minY > app.frame.height * 0.2 else { return }
            // By its grabber, just above the bar's middle.
            bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 6))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.05)))
            RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        }
    }

    /// Scrolls what is in front until `element` is made.
    private func find(_ element: XCUIElement, in app: XCUIApplication, line: UInt = #line) {
        for _ in 0..<12 {
            if element.waitForExistence(timeout: 2), element.isHittable { return }
            app.swipeUp(velocity: .slow)
        }
        printPicture(of: "never showed")
        XCTFail("\(element) never showed", line: line)
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication, line: UInt = #line) {
        find(element, in: app, line: line)
        element.tap()
    }
}
