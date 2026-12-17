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
    var color: Color { Color(hex: Swatch.now.solid(self)?.color ?? paint.color) }

    /// The bloom: the grade's color from the top left, lighter by seven tenths of the way, ending
    /// in the one pink every grade shares at the bottom right (`src/theme/moodGradeBloom.js`).
    var bloomStops: [Gradient.Stop] {
        if let solid = Swatch.now.solid(self) {
            return [Gradient.Stop(color: Color(hex: solid.color), location: 0), Gradient.Stop(color: Color(hex: solid.color), location: 1)]
        }
        return [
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
    var inkOnBloom: Color { Color(hex: Swatch.now.solid(self)?.ink ?? DayPaint.bloomInk) }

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

/// The color study of 2026-12-16 (`docs/engineering/REDESIGN_2026-12.md`): a Debug build launched
/// with `-KairoPalette plain`, `natural`, `nordic` or `apple` draws every mood as one solid color,
/// with no bloom, no aura and neutral glass. `plain` keeps today's hues; the other three are
/// palettes designed in OKLCH and held to `check_palette.py`'s rules as solid colors. A Release
/// build is always `current`. Deleted once Maxi picks.
enum Swatch: String {
    case current, plain, natural, nordic, apple

    static let now: Swatch = {
        #if DEBUG
        if let name = UserDefaults.standard.string(forKey: "KairoPalette"), let swatch = Swatch(rawValue: name) {
            return swatch
        }
        #endif
        return .current
    }()

    /// Decoration off: solid moods, no aura, neutral glass.
    var plainer: Bool { self != .current }

    private static let dark: UInt32 = 0x1C1C1E
    private static let light: UInt32 = 0xFFFFFF

    /// The grade's solid color and the letter's color on it, or nil for the shipping bloom.
    func solid(_ grade: MoodGrade) -> (color: UInt32, ink: UInt32)? {
        let row: [(UInt32, UInt32)]
        switch self {
        case .current: return nil
        // Today's hues, solid.
        case .plain: row = [(0x1B7838, Swatch.light), (0x30D158, Swatch.dark), (0x4A90E2, Swatch.dark), (0xFFD60A, Swatch.dark), (0xFF9F0A, Swatch.dark), (0xFF453A, Swatch.dark)]
        // Refined Natural: jade, eucalyptus, sage, honey, terracotta, dusty rose.
        case .natural: row = [(0x237356, Swatch.light), (0x63A27E, Swatch.dark), (0xACBF96, Swatch.dark), (0xECCE83, Swatch.dark), (0xCC7F57, Swatch.dark), (0xA95D6A, Swatch.light)]
        // Nordic: slate, mineral blue, glacier, sand, clay, muted berry.
        case .nordic: row = [(0x2A4F77, Swatch.light), (0x427BA1, Swatch.light), (0x7FB5C3, Swatch.dark), (0xE3D3AC, Swatch.dark), (0xC18A65, Swatch.dark), (0x9E565A, Swatch.light)]
        // Contemporary Apple: system hues with chroma held back.
        case .apple: row = [(0x037138, Swatch.light), (0x5AC576, Swatch.dark), (0x3E89D7, Swatch.dark), (0xF3D350, Swatch.dark), (0xF59740, Swatch.dark), (0xEB6459, Swatch.dark)]
        }
        let (color, ink) = row[MoodGrade.all.firstIndex(of: grade) ?? 0]
        return (color, ink)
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
