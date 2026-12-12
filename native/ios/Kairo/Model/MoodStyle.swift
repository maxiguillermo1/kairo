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

    /// The year map's color for the grade. The same six colors as Kairo has always used.
    var color: Color {
        switch self {
        case .aPlus: return Color(red: 0x1B / 255, green: 0x78 / 255, blue: 0x38 / 255)
        case .a: return Color(red: 0x30 / 255, green: 0xD1 / 255, blue: 0x58 / 255)
        case .b: return Color(red: 0x4A / 255, green: 0x90 / 255, blue: 0xE2 / 255)
        case .c: return Color(red: 0xFF / 255, green: 0xD6 / 255, blue: 0x0A / 255)
        case .d: return Color(red: 0xFF / 255, green: 0x9F / 255, blue: 0x0A / 255)
        case .f: return Color(red: 0xFF / 255, green: 0x45 / 255, blue: 0x3A / 255)
        }
    }

    /// Text on top of `color`. White reads on the dark green alone (5.5 to 1). On the other five
    /// black is the one that clears 4.5 to 1: white on B is 3.3 and on F 3.4.
    var inkOnColor: Color {
        switch self {
        case .aPlus: return .white
        default: return .black
        }
    }
}
