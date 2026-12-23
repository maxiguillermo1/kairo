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

    /// The grade's paint for the widgets, which draw from hex: the bloom, or one color through.
    func widgetPaint(in palette: MoodPalette) -> WidgetSnapshot.Paint {
        if let solid = palette.solid(self) {
            return WidgetSnapshot.Paint(color: solid.color, mid: solid.color, letter: letter, end: solid.color, ink: solid.ink)
        }
        return WidgetSnapshot.Paint(color: paint.color, mid: paint.mid, letter: letter)
    }

    /// The bloom: the grade's color from the top left, lighter by seven tenths of the way, ending
    /// in the one pink every grade shares at the bottom right (`src/theme/moodGradeBloom.js`). In a
    /// solid palette, the grade's one color.
    func bloomStops(in palette: MoodPalette) -> [Gradient.Stop] {
        if let solid = palette.solid(self) {
            return [Gradient.Stop(color: Color(hex: solid.color), location: 0), Gradient.Stop(color: Color(hex: solid.color), location: 1)]
        }
        return [
            Gradient.Stop(color: Color(hex: paint.color), location: 0),
            Gradient.Stop(color: Color(hex: paint.mid), location: DayPaint.bloomMidLocation),
            Gradient.Stop(color: Color(hex: DayPaint.bloomEnd), location: 1),
        ]
    }

    func bloom(in palette: MoodPalette) -> LinearGradient {
        LinearGradient(stops: bloomStops(in: palette), startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// The one color a day's page is washed with: the grade's own, without the bloom's pink end.
    func washColor(in palette: MoodPalette) -> Color {
        Color(hex: palette.solid(self)?.color ?? paint.color)
    }

    /// A letter set in the middle of the grade's color. The bloom's middle is light for every
    /// grade, so its letter is dark in light and dark mode alike; a solid color has its own.
    /// `check_palette.py` holds every palette to 4.5 to 1.
    func inkOnBloom(in palette: MoodPalette) -> Color {
        Color(hex: palette.solid(self)?.ink ?? DayPaint.bloomInk)
    }

    /// What VoiceOver calls the color, in the palette on the screen.
    func colorName(in palette: MoodPalette) -> String {
        let names: [String]
        switch palette {
        case .current, .plain, .apple: names = ["dark green", "green", "blue", "yellow", "orange", "red"]
        case .natural: names = ["dark green", "green", "sage", "honey", "clay", "rose"]
        case .nordic: names = ["dark blue", "blue", "pale blue", "sand", "clay", "berry"]
        }
        return names[MoodGrade.all.firstIndex(of: self) ?? 0]
    }
}

/// The year map's colors, chosen in Settings → Colors (Maxi, 2026-12-23: every palette of the
/// color study, `docs/engineering/REDESIGN_2026-12.md`, as a choice). `current` is the first
/// Kairo's blooms; the others draw each mood as one solid color: `plain` in the same hues, and three
/// designed in OKLCH. `check_palette.py` reads these rows and holds each one to its rules. The
/// launch argument `-KairoPalette natural` sets the same key, as the screenshots do.
enum MoodPalette: String, CaseIterable, Identifiable, Sendable {
    case current, plain, natural, nordic, apple

    static let key = "KairoPalette"
    var id: String { rawValue }

    var name: String {
        switch self {
        case .current: return "Kairo"
        case .plain: return "Solid"
        case .natural: return "Natural"
        case .nordic: return "Nordic"
        case .apple: return "Clear"
        }
    }

    /// What VoiceOver and the row's second line say about it.
    var detail: String {
        switch self {
        case .current: return "Blooms of color, as Kairo began"
        case .plain: return "The same colors, flat"
        case .natural: return "Jade, sage, honey and clay"
        case .nordic: return "Slate, glacier, sand and berry"
        case .apple: return "Bright, clear and even"
        }
    }

    /// What the widgets are painted with: the one Settings keeps.
    static var saved: MoodPalette {
        UserDefaults.standard.string(forKey: key).flatMap(MoodPalette.init(rawValue:)) ?? .current
    }

    private static let dark: UInt32 = 0x1C1C1E
    private static let light: UInt32 = 0xFFFFFF

    /// The grade's solid color and the letter's color on it, or nil for the bloom.
    func solid(_ grade: MoodGrade) -> (color: UInt32, ink: UInt32)? {
        let row: [(UInt32, UInt32)]
        switch self {
        case .current: return nil
        // Today's hues, solid. F is a touch lighter than the bloom's red (FF453A): solid, that red
        // was 1.6 from A+'s green for red-blind vision, the best day and the worst alike
        // (check_palette.py, 2026-12-23).
        case .plain: row = [(0x1B7838, MoodPalette.light), (0x30D158, MoodPalette.dark), (0x4A90E2, MoodPalette.dark), (0xFFD60A, MoodPalette.dark), (0xFF9F0A, MoodPalette.dark), (0xFF5847, MoodPalette.dark)]
        // Natural: jade, eucalyptus, sage, honey, terracotta, dusty rose.
        case .natural: row = [(0x237356, MoodPalette.light), (0x63A27E, MoodPalette.dark), (0xACBF96, MoodPalette.dark), (0xECCE83, MoodPalette.dark), (0xCC7F57, MoodPalette.dark), (0xA95D6A, MoodPalette.light)]
        // Nordic: slate, mineral blue, glacier, sand, clay, muted berry.
        case .nordic: row = [(0x2A4F77, MoodPalette.light), (0x427BA1, MoodPalette.light), (0x7FB5C3, MoodPalette.dark), (0xE3D3AC, MoodPalette.dark), (0xC18A65, MoodPalette.dark), (0x9E565A, MoodPalette.light)]
        // Clear: the system's hues with their chroma held back.
        case .apple: row = [(0x037138, MoodPalette.light), (0x5AC576, MoodPalette.dark), (0x3E89D7, MoodPalette.dark), (0xF3D350, MoodPalette.dark), (0xF59740, MoodPalette.dark), (0xEB6459, MoodPalette.dark)]
        }
        let (color, ink) = row[MoodGrade.all.firstIndex(of: grade) ?? 0]
        return (color, ink)
    }
}

extension EnvironmentValues {
    /// The palette the screens draw moods in, set once at the root from Settings.
    @Entry var moodPalette: MoodPalette = .current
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
