import SwiftUI

/// Kairo's design system in one place (the 2026-12 redesign, `docs/engineering/REDESIGN_2026-12.md`).
/// Color is the moods' bloom and the habits' own colors; everything else is the system's own text,
/// fills and Liquid Glass, so the person's days are the most colorful thing on the screen.
///
/// - Type: New York, the system serif, for what is the person's own (dates, month names, titles,
///   their notes and their year's sentences); SF for controls and numbers.
/// - Content: the year, the month, a note's words, photos. Plain, crisp, never glass, never a card.
/// - Controls: the six mood drops and the average are Liquid Glass, tinted by their grades. Rows
///   and chips are plain, so the glass that is there is noticed.
/// - Navigation: tab bar, toolbars, sheets. The system's own glass, left to the system.
/// Glass never sits on glass; neighbors share one `GlassGroup` so they blend as one surface.

/// One set of page margins, so every screen's edges line up when you move between them.
enum Page {
    static let margin: CGFloat = 20
    /// The compact sizes (Maxi, 2026-12-12: smaller, simpler). A row is a line of text with air
    /// around it; a control is just taller than its letters. Text sizes still follow the
    /// person's own setting, and every size grows with it.
    static let row: CGFloat = 36
    static let control: CGFloat = 32
    static let chip: CGFloat = 30
    /// The smallest a thing a finger aims at may be, whatever it looks like (HIG, 44 points).
    /// Reached with `reach`, never by drawing the thing bigger.
    static let target: CGFloat = 44
}

/// Kairo's type: New York for the person's own words and days, SF for the rest.
enum Typeface {
    /// A date, a month's name or a title, in the serif.
    static func title(_ style: Font.TextStyle, weight: Font.Weight = .semibold) -> Font {
        .system(style, design: .serif, weight: weight)
    }

    /// The person's own writing: a note, a sentence about their year.
    static let words = Font.system(.body, design: .serif)

    /// The navigation bars' titles in the serif. Called once, before the first bar draws.
    static func styleBars() {
        func serif(_ size: CGFloat, _ weight: UIFont.Weight, _ style: UIFont.TextStyle) -> UIFont {
            let plain = UIFont.systemFont(ofSize: size, weight: weight)
            let font = plain.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: size) } ?? plain
            return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
        }
        let bar = UINavigationBar.appearance()
        bar.largeTitleTextAttributes = [.font: serif(34, .bold, .largeTitle)]
        bar.titleTextAttributes = [.font: serif(17, .semibold, .headline)]
    }
}

/// The spacing scale. Every gap on a screen is one of these.
enum Space {
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
}

/// Corner radii. Controls are capsules; a field and a card are rounded rectangles, continuous.
enum Radius {
    static let field: CGFloat = 16
    static let card: CGFloat = 22
}

/// Kairo's motion: quick, physical, interruptible, and none at all when the person asks for less.
enum Motion {
    /// A choice moving from one place to another: the picked grade, a chip turning done.
    static let select = Animation.snappy(duration: 0.3, extraBounce: 0.06)
    /// Content settling after a change of place: a year stepping, a sheet's preview resizing.
    static let settle = Animation.smooth(duration: 0.35)

    /// `animation`, or none when Reduce Motion is on.
    static func unless(_ reduced: Bool, _ animation: Animation) -> Animation? {
        reduced ? nil : animation
    }
}

/// A section's name: Mood, Note, Habits.
struct SectionLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        // In the serif's italic, as a margin note names what follows; medium, so it still reads
        // when small and gray.
        Text(text)
            .font(.system(.subheadline, design: .serif).weight(.medium).italic())
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The one mark for done: a ring, filled once the thing is done.
struct DoneMark: View {
    let done: Bool

    var body: some View {
        Image(systemName: done ? "checkmark.circle.fill" : "circle")
            .font(.body.weight(done ? .regular : .light))
            .foregroundStyle(done ? Color.primary : Color.secondary)
            .accessibilityHidden(true)
    }
}

/// The mark in front of a row that adds something.
struct AddMark: View {
    var body: some View {
        Image(systemName: "plus")
            .font(.subheadline.weight(.light))
            .foregroundStyle(.secondary)
            // As wide as `DoneMark`, so the words of every row start on one line.
            .frame(width: 20)
            .accessibilityHidden(true)
    }
}

/// Lays its views out in rows, left to right, starting a new row when the next one does not fit.
/// The habit chips sit in one, as in the first Kairo.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                y += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

/// Light, dark, or whatever the iPhone is set to. Kept on this phone in UserDefaults.
enum Appearance: String, CaseIterable {
    case system, light, dark

    static let key = "appearance"

    var scheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    var name: String {
        switch self {
        case .system: return "Match iPhone"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }
}

/// A sun or a moon: a tap turns the app to the other one.
struct AppearanceToggle: View {
    @AppStorage(Appearance.key) private var chosen = Appearance.system
    @Environment(\.colorScheme) private var showing

    var body: some View {
        let dark = showing == .dark
        Button {
            chosen = dark ? .light : .dark
        } label: {
            Image(systemName: dark ? "sun.max" : "moon")
                .font(.footnote.weight(.medium))
                // The sun becomes the moon in place, as the system's own symbols change.
                .contentTransition(.symbolEffect(.replace))
                .frame(width: Page.control, height: Page.control)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(dark ? "Light mode" : "Dark mode")
        .sensoryFeedback(.selection, trigger: chosen)
    }
}

/// Liquid Glass for Kairo's controls (iOS 26 and later): the mood drops, the average, Your year,
/// the open Duo's switch, the add-photo tile. Content (the year, the month, the note's words,
/// photos) stays plain, as Apple's guidance asks: glass is the layer you touch, not what you read.
/// Before iOS 26 the same shapes take a quiet system fill.
extension View {
    @ViewBuilder
    func glass<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = true) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(Glass.regular.tint(tint).interactive(interactive), in: shape)
        } else {
            background(tint?.opacity(0.35) ?? Color(.tertiarySystemFill), in: shape)
        }
    }
}

extension View {
    /// Glass only when `on`.
    @ViewBuilder
    func glass<S: Shape>(_ on: Bool, in shape: S, tint: Color? = nil) -> some View {
        if on {
            glass(in: shape, tint: tint)
        } else {
            self
        }
    }
}

/// Glass shapes near each other blend and morph as one, the way the system's own controls do.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 8
    @ViewBuilder let content: Content

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) { content }
        } else {
            content
        }
    }
}

extension View {
    /// A button in Liquid Glass (iOS 26 and later), the system's own: it lights where it is touched
    /// and morphs with its neighbors. `prominent` fills it with `tint`, for the one action a
    /// screen is for. Before iOS 26, the system's bordered buttons.
    @ViewBuilder
    func glassButton(prominent: Bool = false, tint: Color? = nil) -> some View {
        if #available(iOS 26.0, *) {
            if prominent {
                buttonStyle(.glassProminent).tint(tint)
            } else {
                buttonStyle(.glass).tint(tint)
            }
        } else {
            if prominent {
                buttonStyle(.borderedProminent).tint(tint)
            } else {
                buttonStyle(.bordered).tint(tint)
            }
        }
    }

    /// The words an empty field shows, in the secondary gray. A field's own prompt is drawn in the
    /// system's lighter placeholder gray whatever style it is given (seen in the screenshots), too
    /// faint beside "Add photos". Hidden from VoiceOver, which reads the field's label.
    func hint(_ words: String, shown: Bool, alignment: Alignment = .leading) -> some View {
        background(alignment: alignment) {
            if shown {
                Text(words)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
    }

    /// A row that adds something: on the page, with a hairline under it, no container.
    func addRow() -> some View {
        overlay(alignment: .bottom) {
            Rectangle().fill(Color.primary.opacity(0.1)).frame(height: 0.5)
        }
    }

    /// Answers a finger across `Page.target` without changing what the eye sees or where anything
    /// sits: the hit area reaches past the drawn height, above and below, and the layout does not
    /// move. `limit` caps the reach where a neighbor is closer, so two hit areas meet and never
    /// overlap.
    func reach(from height: CGFloat, limit: CGFloat = .infinity) -> some View {
        let out = min(max(0, (Page.target - height) / 2), limit)
        return padding(.vertical, out)
            .contentShape(Rectangle())
            .padding(.vertical, -out)
    }
}

/// Behind Today: the latest days' moods, softly, at the top of the page, fading into it. A few
/// gradients drawn once; no blur and no per-frame work. Off with Reduce Transparency.
struct TodayAura: View {
    /// The latest days' colors, latest first.
    let colors: [Color]
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var plain

    var body: some View {
        ZStack(alignment: .top) {
            Color(.systemBackground)
            if !plain && !Swatch.now.plainer {
                GeometryReader { space in
                    ForEach(Array(colors.prefix(5).enumerated()), id: \.offset) { place, color in
                        Circle()
                            .fill(RadialGradient(colors: [color.opacity(scheme == .dark ? 0.2 : 0.16), .clear], center: .center, startRadius: 0, endRadius: 170))
                            .frame(width: 340, height: 340)
                            .position(x: space.size.width * TodayAura.across[place], y: TodayAura.down[place])
                    }
                }
                .frame(height: 360)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    private static let across: [CGFloat] = [0.12, 0.85, 0.45, 0.05, 0.7]
    private static let down: [CGFloat] = [20, 60, -30, 160, 190]
}

extension Timeline {
    /// The colors of the latest five days with a mood this year, latest first, for Today's aura.
    var recentColors: [Color] {
        guard let days = yearMaps[DayKey.year(of: today)]?.days else { return [] }
        var out: [Color] = []
        for day in days.reversed() where day.day <= today {
            out.append(day.mood.color)
            if out.count == 5 { break }
        }
        return out
    }
}
