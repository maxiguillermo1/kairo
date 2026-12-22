import Foundation
import os

/// How long a tab takes to show inside the app, from the tap's choice to the new tab laid out, as
/// a signpost interval `FluidityTests.testSwitchingTabsInTheApp` reads. The tests' own clock also
/// counts XCUITest reading the screen after each tap, which a finger never waits for; this does
/// not. Debug and measuring builds only (`KAIRO_MEASURE`): the shipping build logs nothing.
@MainActor
enum TabTiming {
    #if DEBUG || KAIRO_MEASURE
    static let subsystem = "com.maxiguillermo.kairo"
    private static let signposter = OSSignposter(subsystem: subsystem, category: "fluidity")
    private static var open: OSSignpostIntervalState?

    /// A tab was chosen.
    static func began() {
        if let open { signposter.endInterval("Tab switch", open) }
        open = signposter.beginInterval("Tab switch")
    }

    /// The chosen tab appeared. Ends on the next turn of the main queue, after the update that
    /// lays it out has been handed to the screen.
    static func shown() {
        guard let state = open else { return }
        open = nil
        DispatchQueue.main.async { MainActor.assumeIsolated { signposter.endInterval("Tab switch", state) } }
    }
    #else
    static func began() {}
    static func shown() {}
    #endif
}
