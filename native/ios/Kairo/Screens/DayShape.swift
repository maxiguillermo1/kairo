import SwiftUI

/// Kairo 2 Look (Settings): a quiet page where the moods are the only color. The core counts what
/// each day holds besides its mood (`Store::moments`), and VoiceOver says it.
enum DayShape {
    /// What VoiceOver adds to a day in the year.
    static func spoken(moments: UInt32) -> String {
        moments == 0 ? "" : (moments == 1 ? "holds 1 more thing" : "holds \(moments) more things")
    }

    static let key = "dayShapes"
}

extension EnvironmentValues {
    /// Kairo 2 Look is on (Settings).
    @Entry var dayShapes = false
}
