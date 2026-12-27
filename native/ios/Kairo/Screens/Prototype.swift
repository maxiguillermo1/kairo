import Foundation

/// Prototype Mode (Settings, decision 30): Kairo as it looks after years of use. The app opens a
/// store of its own, filled by the core with one made-up person's days since 2010: moods, notes and
/// habits, simulated from a fixed seed, so every phone shows the same life. The person's own days
/// are in another file and are not read or written while it is on.
enum Prototype {
    /// The setting's key, and the launch argument that turns it on (`-prototypeMode YES`).
    /// A UI test's choice stays with its own store, as the lock's does: a test that failed with it
    /// on once left the next ones in the made-up person's days.
    static var key: String {
        #if DEBUG
        if let store = UserDefaults.standard.string(forKey: "KairoStore") { return "prototypeMode-\(store)" }
        #endif
        return "prototypeMode"
    }
    static let file = "prototype.db"
    static let photos = "prototype-photos"

    /// Whether this build has Prototype Mode at all: a Debug build, or the build `phone.sh` puts on
    /// Maxi's own iPhone (`KAIRO_OWNER`). The build `testflight.sh` archives has neither, so a
    /// tester never sees the switch and a saved setting cannot turn it on there.
    static var offered: Bool {
        #if DEBUG || KAIRO_OWNER
        return true
        #else
        return false
        #endif
    }

    static var on: Bool { offered && UserDefaults.standard.bool(forKey: key) }
}
