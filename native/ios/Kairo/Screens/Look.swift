import SwiftUI

/// The three visual directions explored on 2026-12-16, over the same layout and the same data.
/// A Debug build launched with `-KairoLook native`, `glass` or `signature` shows one; without it,
/// the shipping look. The losers are deleted once the comparison is decided.
/// - native: Apple Calendar, Journal and Health. Grouped surfaces, strong type, red for today.
/// - glass: floating Liquid Glass controls over a soft field of the day's own mood color.
/// - signature: Kairo's own. Serif titles, the six blooms always in view, a quiet aura of the week.
enum Look: String {
    case current, native, glass, signature

    static let now: Look = {
        #if DEBUG
        if let name = UserDefaults.standard.string(forKey: "KairoLook"), let look = Look(rawValue: name) {
            return look
        }
        #endif
        return .current
    }()

    /// Titles in New York, the system's serif, for the signature look.
    var serif: Bool { self == .signature }

    /// The look's display font for a title of `style`.
    func title(_ style: Font.TextStyle, weight: Font.Weight = .bold) -> Font {
        serif ? .system(style, design: .serif, weight: weight) : .system(style, weight: weight)
    }

    /// Sets the navigation bars' titles in the look's type. Called once, before the first bar draws.
    static func styleBars() {
        guard now.serif else { return }
        let large = UIFont.systemFont(ofSize: 34, weight: .bold)
        let small = UIFont.systemFont(ofSize: 17, weight: .semibold)
        func serif(_ font: UIFont) -> UIFont {
            font.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: font.pointSize) } ?? font
        }
        let bar = UINavigationBar.appearance()
        bar.largeTitleTextAttributes = [.font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: serif(large))]
        bar.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: serif(small))]
    }
}

/// What sits behind a screen's content in each look. Drawn once from a few colors: no per-pixel
/// effects, no blur.
struct LookBackground: View {
    /// The colors to diffuse, most recent first (the day's mood, then the days before it).
    let colors: [Color]
    /// A page to read, such as the year: the native look keeps it white, as Calendar does.
    var page = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        switch Look.now {
        case .native:
            Color(page ? .systemBackground : .systemGroupedBackground).ignoresSafeArea()
        case .glass:
            // A field of the day's color, strong enough for the glass above it to bend.
            ZStack {
                Color(.systemBackground)
                if let first = colors.first {
                    RadialGradient(colors: [first.opacity(scheme == .dark ? 0.55 : 0.45), .clear], center: UnitPoint(x: 0.15, y: 0.0), startRadius: 0, endRadius: 520)
                    RadialGradient(colors: [Color(hex: DayPaint.bloomEnd).opacity(scheme == .dark ? 0.35 : 0.4), .clear], center: UnitPoint(x: 1.0, y: 0.35), startRadius: 0, endRadius: 460)
                    RadialGradient(colors: [(colors.dropFirst().first ?? first).opacity(0.3), .clear], center: UnitPoint(x: 0.2, y: 0.95), startRadius: 0, endRadius: 480)
                }
            }
            .ignoresSafeArea()
        case .signature:
            // The week's moods, softly, at the top of the page, fading into the paper.
            ZStack(alignment: .top) {
                Color(.systemBackground)
                GeometryReader { space in
                    ZStack {
                        ForEach(Array(colors.prefix(5).enumerated()), id: \.offset) { place, color in
                            Circle()
                                .fill(RadialGradient(colors: [color.opacity(scheme == .dark ? 0.32 : 0.26), .clear], center: .center, startRadius: 0, endRadius: 170))
                                .frame(width: 340, height: 340)
                                .position(x: space.size.width * [0.12, 0.85, 0.45, 0.05, 0.7][place], y: [20, 60, -30, 160, 190][place])
                        }
                    }
                }
                .frame(height: 360)
            }
            .ignoresSafeArea()
        case .current:
            Color(.systemBackground).ignoresSafeArea()
        }
    }
}

extension View {
    /// In the native look, a section on its own grouped surface, as Health and Settings set them.
    /// The other looks leave the section on the page.
    @ViewBuilder
    func lookSection() -> some View {
        if Look.now == .native {
            padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        } else {
            self
        }
    }

    /// A row that adds something: glass in the current and glass looks, a plain row in the others.
    @ViewBuilder
    func lookAddRow() -> some View {
        switch Look.now {
        case .current, .glass:
            padding(.horizontal, 12).glass(in: Capsule(), interactive: false)
        case .native:
            self
        case .signature:
            overlay(alignment: .bottom) {
                Rectangle().fill(Color.primary.opacity(0.1)).frame(height: 0.5)
            }
        }
    }
}

extension Timeline {
    /// The colors of the latest days with a mood this year, latest first, for a look's background.
    var recentColors: [Color] {
        let year = DayKey.year(of: today)
        guard let days = yearMaps[year]?.days else { return [] }
        return days.filter { $0.day <= today }.suffix(7).reversed().map { $0.mood.color }
    }
}
