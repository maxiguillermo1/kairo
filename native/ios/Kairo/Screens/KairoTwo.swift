import SwiftUI

/// Kairo 2 Look (Settings, decision 28): a quiet page where the moods are the only color. Gray paper
/// under every page, near-white sheets for rows, names in lowercase, no color wash and no glass in
/// the page. Layout, controls and features are the same in both looks.
enum KairoTwo {
    /// The setting's key, and the launch argument that turns the look on (`-kairoTwo YES`).
    static let key = "kairoTwo"

    /// What VoiceOver adds to a day in the year: how much it holds besides its mood, as the core
    /// counts it (`Store::moments`).
    static func spoken(moments: UInt32) -> String {
        moments == 0 ? "" : (moments == 1 ? "holds 1 more thing" : "holds \(moments) more things")
    }
}

extension EnvironmentValues {
    /// Kairo 2 Look is on.
    @Entry var kairoTwo = false
}
