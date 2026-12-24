import SwiftUI

/// The first screen of a new Kairo, once: what it is, where it keeps things, and the one thing a
/// person might want on from the start.
struct WelcomeView: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let start: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: Space.xl) {
                // At the largest text the words need the room.
                if !textSize.isAccessibilitySize { YearInColor() }
                Text("Welcome to Kairo")
                    .font(.title.bold())
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: Space.l) {
                    WelcomeLine(symbol: "sun.max", title: "One mood a day", detail: "From A+ to F, with a note if you like.")
                    WelcomeLine(symbol: "square.grid.3x3", title: "Your year in color", detail: "Every day you add becomes part of one picture.")
                    WelcomeLine(symbol: "lock", title: "Only on this iPhone", detail: "No account. Kairo sends nothing anywhere.")
                }
                VStack(alignment: .leading, spacing: Space.s) {
                    VStack(spacing: Space.s) { EveningReminderRows() }
                        .padding(.horizontal, Space.l)
                        .padding(.vertical, Space.s)
                        .background(Color.veil, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    Text(EveningReminderRows.promise)
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                        .padding(.horizontal, Space.l)
                }
            }
            .font(.subheadline)
            .padding(.horizontal, Page.margin)
            .padding(.vertical, Space.xxl)
            .frame(maxWidth: 440)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            Button(action: start) {
                Text("Start")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color(.systemBackground))
                    .frame(maxWidth: 400)
            }
            .glassButton(prominent: true, tint: .primary)
            .controlSize(.large)
            .padding(.horizontal, Page.margin)
            .padding(.vertical, Space.s)
            .frame(maxWidth: .infinity)
            // Solid, so at large text no line is read through the button.
            .background(Color(.systemBackground))
        }
        .background(Color(.systemBackground))
    }

    /// Whether this person still has the welcome to see: their store was new when Kairo first
    /// opened it, and they have not pressed Start.
    static var due: Bool {
        #if DEBUG
        // A UI test, a demo or a screenshot opens on Today unless it asks for the welcome.
        let own = UserDefaults.standard.string(forKey: "KairoStore") == nil && !UserDefaults.standard.bool(forKey: "KairoDemo")
        guard own || UserDefaults.standard.bool(forKey: "KairoWelcome") else { return false }
        #endif
        return UserDefaults.standard.bool(forKey: key)
    }

    private static let key = "welcomeDue"

    static func storeWasNew() {
        UserDefaults.standard.set(true, forKey: key)
    }

    static func seen() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}

private struct WelcomeLine: View {
    @ScaledMetric(relativeTo: .title3) private var mark: CGFloat = 32
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: Space.m) {
            Image(systemName: symbol)
                .font(.title3)
                .frame(width: mark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(detail).foregroundStyle(Color.quiet)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Some days of a year, partly filled: what the app makes, shown and not explained.
private struct YearInColor: View {
    @Environment(\.moodPalette) private var palette
    /// Column by column, top to bottom; a dot is a day still to come.
    private static let days = ["BACAB", "+ABDC", "ABA+B", "CBFDB", "BA+AA", "CBABC", "A+BAD", "BCBA+", "AB...", "....."]

    var body: some View {
        HStack(spacing: Space.xs) {
            ForEach(Self.days.indices, id: \.self) { column in
                VStack(spacing: Space.xs) {
                    ForEach(Array(Self.days[column].enumerated()), id: \.offset) { _, letter in
                        cell(MoodGrade.all.first { $0.letter == (letter == "+" ? "A+" : String(letter)) })
                    }
                }
            }
        }
        .frame(maxWidth: 260)
        .accessibilityHidden(true)
        .accessibilityIgnoresInvertColors()
    }

    private func cell(_ mood: MoodGrade?) -> some View {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(mood.map { AnyShapeStyle($0.bloom(in: palette)) } ?? AnyShapeStyle(Color.primary.opacity(DayPaint.emptyDayOpacity)))
            .aspectRatio(1, contentMode: .fit)
    }
}
