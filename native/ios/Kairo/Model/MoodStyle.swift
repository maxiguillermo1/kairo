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

    /// Each grade's color and the lighter color its bloom passes through, as sRGB hex. These are
    /// the first Kairo's own (`src/theme/colors.js`, `mood` and `moodGradientMid`), which Maxi
    /// asked to keep on 2026-12-12. `native/scripts/check_palette.py` reads these lines.
    private var paint: (color: UInt32, mid: UInt32) {
        switch self {
        case .aPlus: return (0x1B7838, 0x82D194)
        case .a: return (0x30D158, 0xBDF6A8)
        case .b: return (0x4A90E2, 0x8AB4F8)
        case .c: return (0xFFD60A, 0xFFE68A)
        case .d: return (0xFF9F0A, 0xFFC27A)
        case .f: return (0xFF453A, 0xFF8B87)
        }
    }

    /// The grade's bloom for the widgets, which draw from hex.
    var widgetPaint: WidgetSnapshot.Paint {
        WidgetSnapshot.Paint(color: paint.color, mid: paint.mid, letter: letter)
    }

    /// The grade's own color, where one flat color is wanted.
    var color: Color { Color(hex: paint.color) }

    /// The bloom: the grade's color from the top left, lighter by seven tenths of the way, ending
    /// in the one pink every grade shares at the bottom right (`src/theme/moodGradeBloom.js`).
    var bloomStops: [Gradient.Stop] {
        [
            Gradient.Stop(color: Color(hex: paint.color), location: 0),
            Gradient.Stop(color: Color(hex: paint.mid), location: DayPaint.bloomMidLocation),
            Gradient.Stop(color: Color(hex: DayPaint.bloomEnd), location: 1),
        ]
    }

    var bloom: LinearGradient {
        LinearGradient(stops: bloomStops, startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// A letter set in the middle of the bloom. The middle is light for every grade, so the letter
    /// is dark in light and dark mode alike; the check holds it to 4.5 to 1 across the middle half.
    var inkOnBloom: Color { Color(hex: DayPaint.bloomInk) }

    /// What VoiceOver calls the color.
    var colorName: String {
        switch self {
        case .aPlus: return "dark green"
        case .a: return "green"
        case .b: return "blue"
        case .c: return "yellow"
        case .d: return "orange"
        case .f: return "red"
        }
    }
}

enum DayPaint {
    /// Where every bloom ends, where it turns from the grade's color to its lighter one, and the
    /// color of a letter on it. `check_palette.py` reads these three.
    static let bloomEnd: UInt32 = 0xFFB7E5
    static let bloomMidLocation = 0.78
    static let bloomInk: UInt32 = 0x1C1C1E
    /// How strongly the text color is laid over the background for a day with no mood, and for a
    /// day still to come. The check reads the first.
    static let emptyDayOpacity = 0.07
    static let dayToComeOpacity = 0.035
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
