import SwiftUI

/// The Pages look, an experiment inside Prototype Mode: color is how a day felt, shape is what
/// happened in it. A day begins as a circle, and each kind of thing it holds squares off a corner,
/// clockwise from the top left: a note, a habit, a photo, a reminder done or a goal shown up for.
/// A day with all four is a page. Paper, ink and the moods' flat colors; no glass, no gradient.
enum Pages {
    /// The setting's key, and the launch argument that turns the look on (`-kairoPages YES`).
    static let key = "kairoPages"

    /// Only in builds that have Prototype Mode, and there only while it is on. A Debug build also
    /// takes the launch argument over its demo year, for screenshots.
    static func on(_ chosen: Bool, prototype: Bool) -> Bool {
        #if DEBUG
        return chosen
        #else
        return Prototype.offered && prototype && chosen
        #endif
    }

    /// The bloom is a gradient, which this look has none of, so it is drawn in Natural.
    static func palette(_ chosen: MoodPalette) -> MoodPalette { chosen == .current ? .natural : chosen }

    /// "a note, a habit", or nothing for a day that holds only its mood.
    static func words(_ holds: DayHolds) -> String {
        let all: [(Bool, String)] = [(holds.note, "a note"), (holds.habit, "a habit"), (holds.photo, "a photo"), (holds.task, "something done")]
        return all.filter(\.0).map(\.1).joined(separator: ", ")
    }
}

extension EnvironmentValues {
    /// The Pages look is on.
    @Entry var pages = false
}

/// A square whose corners are each round (0) or a page's (1), or on the way between.
struct PageShape: Shape {
    var topLeft: CGFloat = 0
    var topRight: CGFloat = 0
    var bottomRight: CGFloat = 0
    var bottomLeft: CGFloat = 0

    /// A page's corner, as a part of the side. The other end is half the side: a circle.
    static let corner: CGFloat = 0.14

    init(_ holds: DayHolds?) {
        topLeft = holds?.note == true ? 1 : 0
        topRight = holds?.habit == true ? 1 : 0
        bottomRight = holds?.photo == true ? 1 : 0
        bottomLeft = holds?.task == true ? 1 : 0
    }

    /// All four corners alike.
    init(every corner: CGFloat) {
        topLeft = corner
        topRight = corner
        bottomRight = corner
        bottomLeft = corner
    }

    var animatableData: AnimatablePair<AnimatablePair<CGFloat, CGFloat>, AnimatablePair<CGFloat, CGFloat>> {
        get { AnimatablePair(AnimatablePair(topLeft, topRight), AnimatablePair(bottomRight, bottomLeft)) }
        set {
            topLeft = newValue.first.first
            topRight = newValue.first.second
            bottomRight = newValue.second.first
            bottomLeft = newValue.second.second
        }
    }

    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        func radius(_ squared: CGFloat) -> CGFloat {
            // A spring overshoots, so what it gives is held to what can be drawn.
            side * (0.5 + (PageShape.corner - 0.5) * min(max(squared, 0), 1))
        }
        return Path(
            roundedRect: rect,
            cornerRadii: RectangleCornerRadii(topLeading: radius(topLeft), bottomLeading: radius(bottomLeft), bottomTrailing: radius(bottomRight), topTrailing: radius(topRight)),
            style: .circular
        )
    }
}

/// One day as its page: its mood's flat color, its shape, and what is written on it. A day with no
/// mood yet is an outline waiting to be filled.
struct DayPage: View {
    @Environment(\.moodPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let mood: MoodGrade?
    let holds: DayHolds?
    let mark: String
    let side: CGFloat
    var weight: Font.Weight = .bold

    var body: some View {
        let shape = PageShape(holds)
        ZStack {
            if let mood {
                shape.fill(mood.washColor(in: palette))
            } else {
                shape.stroke(Color.primary.opacity(0.3), style: StrokeStyle(lineWidth: max(1, side * 0.012), dash: [side * 0.05]))
            }
            Text(mark)
                .font(.system(size: side * 0.42, weight: weight))
                .monospacedDigit()
                .minimumScaleFactor(0.5)
                .foregroundStyle(mood.map { $0.inkOnBloom(in: palette) } ?? Color.quiet)
        }
        .frame(width: side, height: side)
        // A thing done is a corner folding square: quick, with a little spring, or at once.
        .animation(lessMotion ? nil : .spring(duration: 0.45, bounce: 0.28), value: shape.animatableData)
        .animation(lessMotion ? nil : Motion.settle, value: mood)
        // The color is the meaning, so Smart Invert leaves it.
        .accessibilityIgnoresInvertColors()
        .accessibilityHidden(true)
    }
}

/// The top of a day: its page, its date, and in words what gave the page its shape.
struct DayHero<Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let day: String
    let today: String
    let mood: MoodGrade?
    let holds: DayHolds?
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.l))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 20))
        layout {
            DayPage(mood: mood, holds: holds, mark: String(Int(day.suffix(2)) ?? 0), side: 116)
            VStack(alignment: .leading, spacing: Space.xs) {
                // The number is on the page, so the words are the weekday and the month.
                VStack(alignment: .leading, spacing: 0) {
                    Text(DayKey.weekday(for: day).lowercased())
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Color(.label))
                    Text(month.lowercased())
                        .font(.title2)
                        .foregroundStyle(Color.quiet)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(DayKey.title(for: day, seenFrom: today))
                .accessibilityAddTraits(.isHeader)
                Text(line)
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
            Spacer(minLength: 0)
            trailing()
        }
        .padding(.vertical, Space.m)
    }

    /// "december", and its year when that is not this one.
    private var month: String {
        DayKey.year(of: day) == DayKey.year(of: today) ? DayKey.monthName(DayKey.month(of: day)) : DayKey.monthTitle(for: day)
    }

    private var line: String {
        guard mood != nil else { return "how did it feel?" }
        let words = holds.map(Pages.words) ?? ""
        return words.isEmpty ? "just how it felt, so far" : words
    }
}

/// The six moods as six flat circles; the chosen one is filled.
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
                    Text(grade.letter)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(on ? grade.inkOnBloom(in: palette) : Color(.label))
                        .frame(width: 40, height: 40)
                        .background { Circle().fill(grade.washColor(in: palette).opacity(on ? 1 : 0)) }
                        .overlay { Circle().strokeBorder(grade.washColor(in: palette), lineWidth: 2) }
                        .scaleEffect(on && !lessMotion ? 1.06 : 1)
                        .frame(maxWidth: .infinity, minHeight: Page.target)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("\(grade.letter), \(grade.meaning)")
                .accessibilityAddTraits(on ? [.isSelected] : [])
            }
        }
        .animation(lessMotion ? nil : .spring(duration: 0.35, bounce: 0.3), value: chosen)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mood-row")
        .listRowSeparator(.hidden)
    }
}

/// What each corner stands for, under the calendar.
struct CornerKey: View {
    @ScaledMetric(relativeTo: .caption) private var side: CGFloat = 13

    var body: some View {
        ViewThatFits {
            HStack(spacing: Space.l) { marks }
            VStack(alignment: .leading, spacing: Space.s) { marks }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Corners: a note is the top left, a habit the top right, a photo the bottom right, and something done the bottom left")
    }

    @ViewBuilder
    private var marks: some View {
        mark(DayHolds(note: true, habit: false, photo: false, task: false), "note")
        mark(DayHolds(note: false, habit: true, photo: false, task: false), "habit")
        mark(DayHolds(note: false, habit: false, photo: true, task: false), "photo")
        mark(DayHolds(note: false, habit: false, photo: false, task: true), "done")
    }

    private func mark(_ holds: DayHolds, _ name: String) -> some View {
        HStack(spacing: 6) {
            PageShape(holds).fill(Color(.label)).frame(width: side, height: side)
            Text(name).font(.caption).foregroundStyle(Color.quiet)
        }
    }
}

/// The calendar's side of the opened Duo, turning on the fold like a cover as the phone opens. The
/// day stays where it was. Only when it was closed just before; with Reduce Motion it fades in.
struct OpensLikeACover: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let unfolding: Bool
    @State private var open = false

    func body(content: Content) -> some View {
        let shut = unfolding && !open
        content
            .rotation3DEffect(.degrees(shut && !lessMotion ? 75 : 0), axis: (x: 0, y: 1, z: 0), anchor: .trailing, perspective: 0.35)
            .opacity(shut ? 0 : 1)
            .onAppear {
                withAnimation(lessMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.6, bounce: 0.12)) { open = true }
            }
    }
}
