import SwiftUI

extension MoodGrade {
    static let all: [MoodGrade] = [.aPlus, .a, .b, .c, .d, .f]

    /// The grade as the person sees it.
    var letter: String {
        switch self {
        case .aPlus: return "A+"
        case .a: return "A"
        case .b: return "B"
        case .c: return "C"
        case .d: return "D"
        case .f: return "F"
        }
    }

    /// What VoiceOver reads with the letter.
    var meaning: String {
        switch self {
        case .aPlus: return "Best day"
        case .a: return "Very good"
        case .b: return "Good"
        case .c: return "Neutral"
        case .d: return "Bad"
        case .f: return "Very bad"
        }
    }

    /// Each grade's color and the color of a letter set on it, as sRGB hex.
    ///
    /// The six run in order, deep teal for the best day through sand to rust for the worst, so the
    /// year reads as a scale and not as six unrelated colors. `native/scripts/check_palette.py`
    /// reads these lines and fails when two grades, or a grade and an empty day, are too close to
    /// tell apart with typical, red-blind, green-blind or blue-blind vision, or a letter is under
    /// 4.5 to 1 on its color.
    private var paint: (color: UInt32, ink: UInt32) {
        switch self {
        case .aPlus: return (0x0A625E, 0xFFFFFF)
        case .a: return (0x499D8E, 0x000000)
        case .b: return (0x9DC9B5, 0x000000)
        case .c: return (0xE7D39C, 0x000000)
        case .d: return (0xE0995C, 0x000000)
        case .f: return (0xB8492E, 0xFFFFFF)
        }
    }

    /// The year map's color for the grade.
    var color: Color { Color(hex: paint.color) }

    /// A letter on top of `color`.
    var inkOnColor: Color { Color(hex: paint.ink) }

    /// What VoiceOver calls the color.
    var colorName: String {
        switch self {
        case .aPlus: return "deep teal"
        case .a: return "teal"
        case .b: return "pale green"
        case .c: return "sand"
        case .d: return "amber"
        case .f: return "rust"
        }
    }
}

enum DayPaint {
    /// How strongly the text color is laid over the background for a day with no mood, and for a
    /// day still to come. `check_palette.py` reads both.
    static let emptyDayOpacity = 0.07
    static let dayToComeOpacity = 0.035
    /// How strongly a grade's color shows on the day's row of six once another grade is picked.
    /// Its letter is then in the text color, and the check reads this too.
    static let fadedGradeOpacity = 0.28
}

private extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
