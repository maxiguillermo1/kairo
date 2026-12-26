import Foundation

/// Prototype Mode (Settings, decision 30): Kairo as it looks after years of use. The app opens a
/// store of its own, filled by the core with one made-up person's days since 2010: moods, notes and
/// habits, simulated from a fixed seed, so every phone shows the same life. The person's own days
/// are in another file and are not read or written while it is on.
enum Prototype {
    /// The setting's key, and the launch argument that turns it on (`-prototypeMode YES`).
    static let key = "prototypeMode"
    static let file = "prototype.db"
    static let photos = "prototype-photos"

    static var on: Bool { UserDefaults.standard.bool(forKey: key) }
}
