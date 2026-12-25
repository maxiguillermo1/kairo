import SwiftUI
import UniformTypeIdentifiers

/// The two shapes a year is shared in: square for a feed or a message, tall for a story or a
/// phone's lock screen.
enum CardFormat: String, CaseIterable, Identifiable {
    case square, tall
    var id: String { rawValue }

    /// In points; drawn at three times, so 1080 by 1080 and 1080 by 1920 pixels.
    var size: CGSize {
        switch self {
        case .square: return CGSize(width: 360, height: 360)
        case .tall: return CGSize(width: 360, height: 640)
        }
    }

    /// Months a row: four fill a square, three give the tall card bigger days.
    var columns: Int { self == .square ? 4 : 3 }
    var name: String { self == .square ? "Square" : "Tall" }
}

/// The year as one picture to keep: twelve months of colored days, the year and its average.
/// Only colors leave with it. No note, habit, reminder, goal or photo is drawn, and nothing is
/// made until the person picks where it goes.
struct YearCard: View {
    @Environment(\.moodPalette) private var palette
    let map: YearMap
    /// Days after this one are still to come and drawn fainter.
    let today: String
    var format: CardFormat = .square

    var body: some View {
        let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
        let tall = format == .tall
        let rows = 12 / format.columns
        VStack(alignment: .leading, spacing: 0) {
            header(tall: tall)
            Spacer(minLength: tall ? 28 : 14)
            Grid(horizontalSpacing: tall ? 16 : 13, verticalSpacing: tall ? 20 : 10) {
                ForEach(0..<rows, id: \.self) { row in
                    GridRow {
                        ForEach(0..<format.columns, id: \.self) { column in
                            let month = row * format.columns + column + 1
                            if let shape = map.months.first(where: { Int($0.month) == month }) {
                                CardMonth(year: Int(map.year), shape: shape, days: moods[month] ?? [], today: today, tall: tall)
                            }
                        }
                    }
                }
            }
            Spacer(minLength: tall ? 28 : 10)
            Text("Kairo")
                .font(.system(size: tall ? 12 : 10, weight: .semibold))
                .foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: tall ? .center : .trailing)
        }
        .padding(tall ? 28 : 20)
        .frame(width: format.size.width, height: format.size.height)
        .background(Color(.systemBackground))
    }

    @ViewBuilder
    private func header(tall: Bool) -> some View {
        let year = Text(String(map.year))
            .font(.system(size: tall ? 40 : 26, weight: .bold))
        if tall {
            VStack(alignment: .leading, spacing: 6) {
                year
                average(size: 15)
            }
            .padding(.top, 24)
        } else {
            HStack(alignment: .firstTextBaseline) {
                year
                Spacer()
                average(size: 13)
            }
        }
    }

    @ViewBuilder
    private func average(size: CGFloat) -> some View {
        if let average = map.average {
            HStack(spacing: 6) {
                Text("Average \(average.percent)%")
                    .font(.system(size: size, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                Text(average.grade.letter)
                    .font(.system(size: size * 0.72, weight: .bold))
                    .foregroundStyle(average.grade.inkOnBloom(in: palette))
                    .frame(width: size * 1.45, height: size * 1.45)
                    .background(average.grade.bloom(in: palette), in: Circle())
            }
        }
    }
}

private struct CardMonth: View {
    @Environment(\.moodPalette) private var palette
    let year: Int
    let shape: MonthShape
    let days: [DayMood]
    let today: String
    let tall: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: tall ? 6 : 4) {
            Text(DayKey.monthShort(Int(shape.month)))
                .font(.system(size: tall ? 11 : 9, weight: .semibold))
                .foregroundStyle(.secondary)
            Canvas { context, size in
                let gap = size.width * 0.03
                let cell = (size.width - gap * 6) / 7
                let moods = Dictionary(uniqueKeysWithValues: days.map { (Int($0.dayOfMonth), $0.mood) })
                for day in 1...Int(shape.days) {
                    let slot = Int(shape.firstWeekday) + day - 1
                    let rect = CGRect(
                        x: CGFloat(slot % 7) * (cell + gap),
                        y: CGFloat(slot / 7) * (cell + gap),
                        width: cell,
                        height: cell
                    )
                    let path = Path(ellipseIn: rect)
                    if let mood = moods[day] {
                        context.fill(path, with: .linearGradient(
                            Gradient(stops: mood.bloomStops(in: palette)),
                            startPoint: CGPoint(x: rect.minX, y: rect.minY),
                            endPoint: CGPoint(x: rect.maxX, y: rect.maxY)
                        ))
                    } else {
                        let key = DayKey.key(year: year, month: Int(shape.month), day: day)
                        let faint = key > today ? DayPaint.dayToComeOpacity : DayPaint.emptyDayOpacity
                        context.fill(path, with: .color(.primary.opacity(faint)))
                    }
                }
            }
            // Six rows of weeks, so every month is the same height and the rows line up.
            .aspectRatio(7.0 / 6.0, contentMode: .fit)
        }
        .frame(maxWidth: .infinity)
    }
}

/// The card as a file the share sheet can hand on. Drawn only when the person picks where it
/// goes, straight into memory: no file is left behind.
struct YearPicture: Transferable {
    let map: YearMap
    let today: String
    let format: CardFormat
    let dark: Bool
    /// Given here because an image renderer draws outside the app's views and their environment.
    let palette: MoodPalette

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { picture in
            try await picture.png()
        }
        .suggestedFileName { "Kairo \($0.map.year).png" }
    }

    @MainActor
    func png() throws -> Data {
        let renderer = ImageRenderer(
            content: YearCard(map: map, today: today, format: format)
                .environment(\.colorScheme, dark ? .dark : .light)
                .environment(\.moodPalette, palette)
        )
        renderer.scale = 3
        guard let image = renderer.uiImage, let data = image.pngData() else {
            throw CocoaError(.fileWriteUnknown)
        }
        return data
    }
}

/// What Share Year opens: the exact picture that will be sent, its shape and its light or dark,
/// and the system's share button.
struct ShareYearSheet: View {
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @Environment(\.kairoTwo) private var two
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @Environment(\.moodPalette) private var palette
    let map: YearMap
    let today: String
    @State private var format: CardFormat = .square
    @State private var dark: Bool?

    var body: some View {
        let dark = dark ?? (scheme == .dark)
        NavigationStack {
            VStack(spacing: 20) {
                GeometryReader { space in
                    let size = format.size
                    let fit = min(space.size.width / size.width, space.size.height / size.height)
                    YearCard(map: map, today: today, format: format)
                        .environment(\.colorScheme, dark ? .dark : .light)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        // A hairline edge, so a dark picture still reads as a picture on a dark sheet.
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.primary.opacity(0.12), lineWidth: 1))
                        .shadow(color: .black.opacity(0.18), radius: 16, y: 6)
                        .scaleEffect(fit)
                        .frame(width: size.width * fit, height: size.height * fit)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Preview of the \(format.name.lowercased()) picture of \(String(map.year)), \(dark ? "dark" : "light")")
                        .accessibilityAddTraits(.isImage)
                        .accessibilityIdentifier("share-preview")
                }
                .animation(Motion.unless(lessMotion, Motion.settle), value: format)
                Picker("Shape", selection: $format) {
                    ForEach(CardFormat.allCases) { Text($0.name).tag($0) }
                }
                .pickerStyle(.segmented)
                Picker("Appearance", selection: Binding(get: { dark }, set: { self.dark = $0 })) {
                    Text("Light").tag(false)
                    Text("Dark").tag(true)
                }
                .pickerStyle(.segmented)
                ShareLink(
                    item: YearPicture(map: map, today: today, format: format, dark: dark, palette: palette),
                    preview: SharePreview("\(String(map.year)) in Kairo", image: Image(systemName: "circle.grid.3x3.fill"))
                ) {
                    Text("Share")
                        .font(.body.weight(.semibold))
                        // The background's color on a text-colored button: dark on light, light on dark.
                        .foregroundStyle(Color(.systemBackground))
                        .frame(maxWidth: .infinity, minHeight: 30)
                }
                // The one thing this sheet is for: the system's prominent glass, in the text color,
                // so it reads in light and dark without a color of its own competing with the year.
                .glassButton(prominent: true, tint: .primary)
            }
            .padding(.horizontal, Page.margin)
            .padding(.bottom, 12)
            .navigationTitle("Share \(String(map.year))".quiet(two))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}
