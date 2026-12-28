import SwiftUI

/// The Pages look (the Kairo 2 design study), in builds that have Prototype Mode and in no build
/// testers get: color is how a day felt, and where a day is drawn big enough to read, its shape is
/// how much is in it. A day that is only a mood is a dot. The first thing kept in it makes it a page,
/// and more lay pages under that one, so a full day is a thick one. What the things are is read by
/// opening the day. Paper, ink and the moods' flat colors; no glass, no gradient.
enum Pages {
    /// The setting's key, and the launch argument that turns the look on (`-pagesLook YES`).
    static let key = "pagesLook"

    /// On from the start in the build `phone.sh` puts on Maxi's iPhone, so what he opens is the look
    /// being worked on; Settings turns it off. A Debug build, which the UI tests drive, asks for it.
    #if KAIRO_OWNER
    static let byDefault = true
    #else
    static let byDefault = false
    #endif

    /// "1 day", "27 days".
    static func days(_ count: Int) -> String { count == 1 ? "1 day" : "\(count) days" }

    static func on(_ chosen: Bool) -> Bool { Prototype.offered && chosen }

    /// The bloom is a gradient, which this look has none of, so it is drawn in the same hues, flat.
    static func palette(_ chosen: MoodPalette) -> MoodPalette { chosen == .current ? .plain : chosen }
}

extension EnvironmentValues {
    /// The Pages look is on.
    @Entry var pages = false
}

/// Where the pages of one day lie in its square: the first at the top left, always in the same place,
/// so its number does not move as the day fills, and each under it a step down and to the right.
struct Pile {
    let front: CGRect
    private let step: CGFloat
    /// The bare line between two pages.
    private let gap: CGFloat

    /// The most pages the core gives a day (`kairo_core::pages`).
    static let most = 4

    init(in square: CGRect) {
        let side = min(square.width, square.height)
        front = CGRect(x: square.minX + side * 0.02, y: square.minY + side * 0.02, width: side * 0.8, height: side * 0.8)
        step = side * 0.06
        gap = side * 0.026
    }

    /// The day itself: a dot (`page` 0), a page (1), or on the way between.
    func day(page: CGFloat) -> Path { Pile.sheet(front, page: page) }

    /// What shows of the page `below` under the first: all but what the one over it covers. `out` is how
    /// far it has slid from under that one, 1 when it is there.
    func edge(_ below: Int, out: CGFloat = 1) -> Path {
        let over = front.offsetBy(dx: step * CGFloat(below - 1), dy: step * CGFloat(below - 1))
        let under = over.offsetBy(dx: step * out, dy: step * out)
        let cover = over.insetBy(dx: -gap, dy: -gap)
        let round = under.width * Pile.round
        guard under.maxX > cover.maxX, under.maxX - cover.maxX < round else { return Path() }
        // Drawn as the one narrow shape it is. Taking one page's path from the other's gives the same
        // picture and is slow, and a month has some sixty of these.
        let coverRound = cover.width * Pile.round
        let start = Angle(radians: -acos((cover.maxX - (under.maxX - round)) / round))
        let end = Angle(radians: .pi - asin((cover.maxY - (under.maxY - round)) / round))
        var path = Path()
        path.addArc(center: CGPoint(x: under.maxX - round, y: under.minY + round), radius: round, startAngle: start, endAngle: .zero, clockwise: false)
        path.addArc(center: CGPoint(x: under.maxX - round, y: under.maxY - round), radius: round, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
        path.addArc(center: CGPoint(x: under.minX + round, y: under.maxY - round), radius: round, startAngle: .degrees(90), endAngle: end, clockwise: false)
        path.addArc(center: CGPoint(x: cover.maxX - coverRound, y: cover.maxY - coverRound), radius: coverRound, startAngle: .degrees(90), endAngle: .zero, clockwise: true)
        path.closeSubpath()
        return path
    }

    /// A page's corner, as a part of its side; a dot's is half.
    private static let round: CGFloat = 0.21

    /// Fainter the deeper it lies.
    static func strength(_ below: Int) -> Double { [1, 0.62, 0.42, 0.28][min(below, most - 1)] }

    private static func sheet(_ rect: CGRect, page: CGFloat) -> Path {
        // A spring overshoots, so what it gives is held to what can be drawn.
        let round = 0.5 - (0.5 - Pile.round) * min(max(page, 0), 1)
        return Path(roundedRect: rect, cornerRadius: rect.width * round, style: .circular)
    }
}

private struct FrontPage: Shape {
    var page: CGFloat
    var animatableData: CGFloat {
        get { page }
        set { page = newValue }
    }
    func path(in rect: CGRect) -> Path { Pile(in: rect).day(page: page) }
}

private struct PageUnder: Shape {
    let below: Int
    var out: CGFloat
    var animatableData: CGFloat {
        get { out }
        set { out = newValue }
    }
    func path(in rect: CGRect) -> Path { Pile(in: rect).edge(below, out: min(max(out, 0), 1.2)) }
}

/// One day as its pile of pages, in one color. A thing kept slides one more page out from under it.
struct DayPile<Fill: ShapeStyle>: View {
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let pages: Int
    let color: Fill

    var body: some View {
        ZStack {
            ForEach(1..<Pile.most, id: \.self) { below in
                PageUnder(below: below, out: pages > below ? 1 : 0)
                    .fill(color)
                    .opacity(pages > below ? Pile.strength(below) : 0)
            }
            FrontPage(page: pages > 0 ? 1 : 0).fill(color)
        }
        .animation(lessMotion ? nil : .spring(duration: 0.45, bounce: 0.28), value: pages)
    }
}

/// A day in a list: its pile in its mood's flat color, with the mood's letter on it.
struct DayPage: View {
    @Environment(\.moodPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let mood: MoodGrade
    let pages: Int
    let side: CGFloat

    var body: some View {
        let front = Pile(in: CGRect(x: 0, y: 0, width: side, height: side)).front
        DayPile(pages: pages, color: mood.washColor(in: palette))
            .overlay {
                Text(mood.letter)
                    .font(.system(size: side * 0.4, weight: .bold))
                    .minimumScaleFactor(0.5)
                    .foregroundStyle(mood.inkOnBloom(in: palette))
                    .frame(width: front.width, height: front.height)
                    .position(x: front.midX, y: front.midY)
            }
            .frame(width: side, height: side)
            .animation(lessMotion ? nil : Motion.settle, value: mood)
            // The color is the meaning, so Smart Invert leaves it.
            .accessibilityIgnoresInvertColors()
            .accessibilityHidden(true)
    }
}

/// The six moods as six dots with their letters under them; ink rings the chosen one.
struct MoodRow: View {
    @Environment(\.moodPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let chosen: MoodGrade?
    let pick: (MoodGrade) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(MoodGrade.all, id: \.self) { grade in
                let on = chosen == grade
                Button { pick(grade) } label: {
                    VStack(spacing: 10) {
                        Circle()
                            .fill(grade.washColor(in: palette))
                            .frame(width: 34, height: 34)
                            .accessibilityIgnoresInvertColors()
                            .overlay {
                                Circle()
                                    .stroke(Color(.label), lineWidth: 2)
                                    .frame(width: 44, height: 44)
                                    .scaleEffect(on || lessMotion ? 1 : 0.8)
                                    .opacity(on ? 1 : 0)
                            }
                        Text(grade.letter)
                            .font(.caption.weight(on ? .semibold : .regular))
                            .foregroundStyle(on ? Color(.label) : Color.quiet)
                    }
                    .frame(maxWidth: .infinity, minHeight: 76)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("\(grade.letter), \(grade.meaning)")
                .accessibilityAddTraits(on ? [.isSelected] : [])
            }
        }
        .animation(lessMotion ? nil : .spring(duration: 0.35, bounce: 0.35), value: chosen)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mood-row")
    }
}

/// What a day's pages say, under the calendar: from a day that is only a color to a full one.
struct PileKey: View {
    @ScaledMetric(relativeTo: .caption) private var side: CGFloat = 20

    var body: some View {
        ViewThatFits {
            HStack(spacing: Space.m) {
                Text("just a mood").fixedSize()
                piles
                Text("a full day").fixedSize()
            }
            VStack(spacing: Space.s) {
                piles
                Text("just a mood, to a full day").multilineTextAlignment(.center)
            }
        }
        .font(.caption)
        .foregroundStyle(Color.quiet)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("A dot is a day with just a mood. The more a day holds, the more pages it has")
    }

    private var piles: some View {
        HStack(spacing: 8) {
            ForEach(0...Pile.most, id: \.self) { pages in
                DayPile(pages: pages, color: Color(.label)).frame(width: side, height: side)
            }
        }
    }
}

/// The calendar's side of the opened Duo, turning on the fold like a cover as the phone opens. The
/// day stays where it was. Only when it was closed just before; with Reduce Motion it fades in.
struct OpensLikeACover: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let unfolding: Bool
    /// The fold runs across, so the page lifts from its lower edge.
    var across = false
    @State private var open = false

    func body(content: Content) -> some View {
        let shut = unfolding && !open
        content
            .rotation3DEffect(.degrees(shut && !lessMotion ? 75 : 0), axis: (x: across ? -1 : 0, y: across ? 0 : 1, z: 0), anchor: across ? .bottom : .trailing, perspective: 0.35)
            .opacity(shut ? 0 : 1)
            .onAppear {
                withAnimation(lessMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.6, bounce: 0.12)) { open = true }
            }
    }
}
