import SwiftUI

/// Kairo's look in one place, taken from the first Kairo (`src/theme`, `src/components/mood`,
/// `src/components/habits`): color is the moods' bloom and the habits' own colors, everything else is
/// the system's own text and fills.

/// One set of page margins, so every screen's edges line up when you move between them.
enum Page {
    static let margin: CGFloat = 20
    /// The compact sizes (Maxi, 2026-12-12: smaller, simpler). A row is a line of text with air
    /// around it; a control is just taller than its letters. Text sizes still follow the
    /// person's own setting, and every size grows with it.
    static let row: CGFloat = 36
    static let control: CGFloat = 32
    static let chip: CGFloat = 30
}

/// A section's name in small capitals, as the first Kairo's MOOD, NOTE and HABITS.
struct SectionLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text.uppercased())
            .font(.caption.weight(.medium))
            .tracking(0.6)
            .foregroundStyle(.secondary)
            .accessibilityLabel(text)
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
                .frame(width: Page.control, height: Page.control)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(dark ? "Light mode" : "Dark mode")
        .sensoryFeedback(.selection, trigger: chosen)
    }
}
