import XCTest

/// Gate 3: how quick Kairo feels, as numbers. `native/scripts/measure-fluid.sh` runs these against a
/// Release build in the Simulator on the demo year; `build.sh` skips them. They report and do not
/// fail: a Simulator on a shared CI Mac is a trend between revisions, not what a phone feels.
@MainActor
final class FluidityTests: XCTestCase {
    private func options(_ times: Int = 8) -> XCTMeasureOptions {
        let options = XCTMeasureOptions()
        options.iterationCount = times
        return options
    }

    private func openDemo() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES"]
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Today"].waitForExistence(timeout: 30))
        return app
    }

    /// From the tap on the icon to the first screen drawn.
    func testOpening() {
        let app = XCUIApplication()
        app.launchArguments = ["-KairoDemo", "YES"]
        measure(metrics: [XCTApplicationLaunchMetric()], options: options(5)) {
            app.launch()
        }
    }

    /// Today, Year, Journal and back, each until its own heading shows.
    func testSwitchingTabs() {
        let app = openDemo()
        let tabs = app.tabBars
        let year = String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        measure(metrics: [XCTClockMetric()], options: options()) {
            tabs.buttons["Year"].tap()
            XCTAssertTrue(app.navigationBars[year].waitForExistence(timeout: 5))
            tabs.buttons["Journal"].tap()
            XCTAssertTrue(app.navigationBars["Journal"].waitForExistence(timeout: 5))
            tabs.buttons["Today"].tap()
            XCTAssertTrue(app.navigationBars["Today"].waitForExistence(timeout: 5))
        }
    }

    /// The same three switches, timed inside the app (`TabTiming`): from the tap's choice to the
    /// tab laid out, without the time XCUITest spends reading the screen after each tap.
    func testSwitchingTabsInTheApp() {
        let app = openDemo()
        let tabs = app.tabBars
        let year = String(Calendar(identifier: .gregorian).component(.year, from: Date()))
        let shown = XCTOSSignpostMetric(subsystem: "com.maxiguillermo.kairo", category: "fluidity", name: "Tab switch")
        measure(metrics: [shown], options: options()) {
            tabs.buttons["Year"].tap()
            XCTAssertTrue(app.navigationBars[year].waitForExistence(timeout: 5))
            tabs.buttons["Journal"].tap()
            XCTAssertTrue(app.navigationBars["Journal"].waitForExistence(timeout: 5))
            tabs.buttons["Today"].tap()
            XCTAssertTrue(app.navigationBars["Today"].waitForExistence(timeout: 5))
        }
    }

    /// Two moods picked in turn on Today, each until it shows as chosen.
    func testPickingMoods() {
        let app = openDemo()
        let good = app.segmentedControls["mood"].buttons["B"]
        let okay = app.segmentedControls["mood"].buttons["C"]
        XCTAssertTrue(good.waitForExistence(timeout: 10))
        measure(metrics: [XCTClockMetric()], options: options()) {
            good.tap()
            XCTAssertTrue(wait(for: good))
            okay.tap()
            XCTAssertTrue(wait(for: okay))
        }
    }

    /// A fast swipe through the journal and back.
    func testScrollingTheJournal() {
        let app = openDemo()
        app.tabBars.buttons["Journal"].tap()
        let list = app.collectionViews.firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 10))
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric, XCTClockMetric()], options: options(5)) {
            list.swipeUp(velocity: .fast)
            list.swipeDown(velocity: .fast)
        }
    }

    private func wait(for button: XCUIElement) -> Bool {
        let chosen = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: button)
        return XCTWaiter().wait(for: [chosen], timeout: 5) == .completed
    }
}
