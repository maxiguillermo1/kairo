import Foundation
import HealthKit

/// Reads a day's step count from the Health app, on the phone. Kairo asks only to read steps,
/// writes nothing to Health, and keeps no count: it is read again each time it is shown.
enum StepsReader {
    private static let store = HKHealthStore()
    private static let steps = HKQuantityType(.stepCount)

    /// False on a device without Health, such as some iPads.
    static var available: Bool { HKHealthStore.isHealthDataAvailable() }

    /// Asks once for permission to read steps. iOS shows its own sheet the first time and never
    /// again; it does not say whether the person allowed it, so a refusal reads as no steps.
    static func askToRead() async {
        guard available else { return }
        try? await store.requestAuthorization(toShare: [], read: [steps])
    }

    /// The steps counted on `day`, a `YYYY-MM-DD` key on the phone's own clock. Nil when Health
    /// could not be read, as while the phone is locked: that is not a day of no steps.
    static func count(on day: String) async -> UInt32? {
        guard available, let noon = DayKey.date(for: day) else { return nil }
        let calendar = DayKey.calendar
        let start = calendar.startOfDay(for: noon)
        guard let end = calendar.date(byAdding: .day, value: 1, to: start) else { return nil }
        let within = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let query = HKStatisticsQueryDescriptor(
            predicate: HKSamplePredicate.quantitySample(type: steps, predicate: within),
            options: .cumulativeSum
        )
        // No samples, or no permission to read them: iOS answers both the same way.
        do {
            let total = try await query.result(for: store)?.sumQuantity()?.doubleValue(for: .count()) ?? 0
            return UInt32(clamping: Int(total.rounded()))
        } catch let error as HKError where error.code == .errorNoData {
            return 0
        } catch {
            return nil
        }
    }
}
