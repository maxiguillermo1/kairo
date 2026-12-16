import SwiftUI
import UniformTypeIdentifiers

/// The year as one picture to share: twelve months of colored days, the year and its average.
/// Only colors leave with it. No note, habit, reminder, goal or photo is drawn, and nothing is
/// made until the person picks where it goes.
struct YearCard: View {
    let map: YearMap
    /// Days after this one are still to come and drawn fainter.
    let today: String

    /// 9 by 10, inside what Instagram and Messages show uncropped. Drawn at three times, 1080 by 1200.
    static let size = CGSize(width: 360, height: 400)

    var body: some View {
        let moods = Dictionary(grouping: map.days, by: { Int($0.month) })
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text(String(map.year))
                    .font(.system(size: 30, weight: .bold, design: .rounded))
                Spacer()
                if let average = map.average {
                    Text("\(average.percent)%")
                        .font(.system(size: 15, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Text(average.grade.letter)
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(average.grade.inkOnBloom)
                        .frame(width: 22, height: 22)
                        .background(average.grade.bloom, in: Circle())
                }
            }
            // Four months a row, each as wide as a quarter of the card, so the year fills it.
            Grid(horizontalSpacing: 14, verticalSpacing: 14) {
                ForEach(0..<3, id: \.self) { row in
                    GridRow {
                        ForEach(0..<4, id: \.self) { column in
                            let month = row * 4 + column + 1
                            if let shape = map.months.first(where: { Int($0.month) == month }) {
                                CardMonth(year: Int(map.year), shape: shape, days: moods[month] ?? [], today: today)
                            }
                        }
                    }
                }
            }
            Spacer(minLength: 0)
            Text("Kairo")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(24)
        .frame(width: YearCard.size.width, height: YearCard.size.height)
        .background(Color(.systemBackground))
    }
}

private struct CardMonth: View {
    let year: Int
    let shape: MonthShape
    let days: [DayMood]
    let today: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(DayKey.monthShort(Int(shape.month)))
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(.secondary)
            Canvas { context, size in
                let gap: CGFloat = 1.5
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
                            Gradient(stops: mood.bloomStops),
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
            .aspectRatio(7.0 / 6.0, contentMode: .fit)
        }
        .frame(maxWidth: .infinity)
    }
}

/// The card as a file the share sheet can hand on. It is drawn only when the person picks where
/// it goes, in the light or dark the app shows.
struct YearPicture: Transferable {
    let map: YearMap
    let today: String
    let dark: Bool

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { picture in
            try await picture.png()
        }
        .suggestedFileName { "Kairo \($0.map.year).png" }
    }

    @MainActor
    func png() throws -> Data {
        let renderer = ImageRenderer(
            content: YearCard(map: map, today: today).environment(\.colorScheme, dark ? .dark : .light)
        )
        renderer.scale = 3
        guard let image = renderer.uiImage, let data = image.pngData() else {
            throw CocoaError(.fileWriteUnknown)
        }
        return data
    }
}
