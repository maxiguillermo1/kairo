import SwiftUI
import WidgetKit

/// The widgets: this month in color, today's grade beside it, and today's grade alone for the Lock
/// Screen and the iPhone Duo's side. They draw the snapshot the app writes; they read no store.
@main
struct KairoWidgets: WidgetBundle {
    var body: some Widget {
        MonthWidget()
        TodayWidget()
    }
}

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
    /// Whether the snapshot was written today, so its today is still today.
    var current: Bool { snapshot?.made == WidgetSnapshot.todayKey(now: date) }
}

struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: Date(), snapshot: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: Date(), snapshot: WidgetSnapshot.read()))
    }

    /// One entry now and one at the next midnight, when today moves on. The app asks for a new
    /// timeline whenever a day changes.
    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let now = Date()
        let snapshot = WidgetSnapshot.read()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let midnight = calendar.nextDate(after: now, matching: DateComponents(hour: 0, minute: 0), matchingPolicy: .nextTime) ?? now.addingTimeInterval(3600)
        completion(Timeline(
            entries: [SnapshotEntry(date: now, snapshot: snapshot), SnapshotEntry(date: midnight, snapshot: snapshot)],
            policy: .after(midnight)
        ))
    }
}

extension Color {
    init(widgetHex hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

private func bloom(_ paint: WidgetSnapshot.Paint) -> LinearGradient {
    LinearGradient(
        stops: [
            .init(color: Color(widgetHex: paint.color), location: 0),
            .init(color: Color(widgetHex: paint.mid), location: WidgetSnapshot.bloomMidLocation),
            .init(color: Color(widgetHex: WidgetSnapshot.bloomEnd), location: 1),
        ],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )
}

/// The month as circles, Sunday first, today ringed.
private struct MonthDots: View {
    let snapshot: WidgetSnapshot
    let current: Bool

    var body: some View {
        GeometryReader { space in
            let rows = (snapshot.firstWeekday + snapshot.daysInMonth + 6) / 7
            let gap: CGFloat = 3
            let cell = min((space.size.width - gap * 6) / 7, (space.size.height - gap * CGFloat(rows - 1)) / CGFloat(rows))
            Canvas { context, _ in
                for day in 1...snapshot.daysInMonth {
                    let slot = snapshot.firstWeekday + day - 1
                    let rect = CGRect(x: CGFloat(slot % 7) * (cell + gap), y: CGFloat(slot / 7) * (cell + gap), width: cell, height: cell)
                    let isToday = current && day == snapshot.today
                    let inner = isToday ? rect.insetBy(dx: 2.5, dy: 2.5) : rect
                    if let paint = snapshot.days[day] {
                        context.fill(Path(ellipseIn: inner), with: .linearGradient(
                            Gradient(stops: [
                                .init(color: Color(widgetHex: paint.color), location: 0),
                                .init(color: Color(widgetHex: paint.mid), location: WidgetSnapshot.bloomMidLocation),
                                .init(color: Color(widgetHex: WidgetSnapshot.bloomEnd), location: 1),
                            ]),
                            startPoint: inner.origin,
                            endPoint: CGPoint(x: inner.maxX, y: inner.maxY)
                        ))
                    } else {
                        let toCome = current && day > snapshot.today
                        context.fill(Path(ellipseIn: inner), with: .color(.primary.opacity(toCome ? 0.04 : 0.09)))
                    }
                    if isToday {
                        context.stroke(Path(ellipseIn: rect.insetBy(dx: 0.75, dy: 0.75)), with: .color(.primary.opacity(0.6)), lineWidth: 1.5)
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(snapshot.monthName): \(snapshot.days.count) days with a mood")
    }
}

/// Today's grade as a bloom circle with its letter, or an empty ring before it is picked.
private struct TodayDot: View {
    let paint: WidgetSnapshot.Paint?

    var body: some View {
        if let paint {
            Circle()
                .fill(bloom(paint))
                .overlay {
                    Text(paint.letter)
                        .font(.system(.title2, design: .rounded).weight(.bold))
                        .foregroundStyle(Color(widgetHex: WidgetSnapshot.ink))
                        .minimumScaleFactor(0.5)
                }
                .accessibilityLabel("Today, mood \(paint.letter)")
        } else {
            Circle()
                .strokeBorder(Color.primary.opacity(0.25), style: StrokeStyle(lineWidth: 1.5, dash: [3, 3]))
                .overlay {
                    Image(systemName: "plus")
                        .font(.title3.weight(.light))
                        .foregroundStyle(.secondary)
                }
                .accessibilityLabel("Today, no mood yet")
        }
    }
}

private struct OpenKairo: View {
    var body: some View {
        Text("Open Kairo to see your days here.")
            .font(.caption)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
    }
}

struct MonthWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KairoMonth", provider: SnapshotProvider()) { entry in
            MonthWidgetView(entry: entry)
                // Hidden on a locked iPhone (Lock Screen, StandBy): moods are private.
                .privacySensitive()
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("This month")
        .description("Your month in color, today ringed.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct MonthWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SnapshotEntry

    var body: some View {
        if let snapshot = entry.snapshot {
            let todayPaint = entry.current ? snapshot.days[snapshot.today] : nil
            switch family {
            case .systemMedium:
                HStack(spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Today")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        TodayDot(paint: todayPaint)
                            .frame(width: 56, height: 56)
                        Spacer(minLength: 0)
                        if let average = snapshot.average {
                            Text("\(snapshot.monthName) \(average)")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                    }
                    MonthDots(snapshot: snapshot, current: entry.current)
                }
            default:
                VStack(alignment: .leading, spacing: 6) {
                    Text(snapshot.monthName)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    MonthDots(snapshot: snapshot, current: entry.current)
                }
            }
        } else {
            OpenKairo()
        }
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KairoToday", provider: SnapshotProvider()) { entry in
            TodayWidgetView(entry: entry)
                .privacySensitive()
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Today")
        .description("Today's mood, at a glance.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryInline])
    }
}

struct TodayWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SnapshotEntry

    var body: some View {
        let paint = entry.current ? entry.snapshot.flatMap { $0.days[$0.today] } : nil
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Text(paint?.letter ?? "–")
                    .font(.system(.title, design: .rounded).weight(.bold))
            }
            .accessibilityLabel(paint.map { "Today, mood \($0.letter)" } ?? "Today, no mood yet")
        case .accessoryInline:
            Text(paint.map { "Today \($0.letter)" } ?? "Kairo: pick today's mood")
        default:
            VStack(spacing: 8) {
                TodayDot(paint: paint)
                    .frame(width: 72, height: 72)
                Text(paint == nil ? "How was today?" : "Today")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
            }
        }
    }
}
