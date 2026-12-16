import SwiftUI
import UIKit

@main
struct KairoApp: App {
    @State private var timeline: Timeline
    @State private var lock = PrivacyLock()
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    init() {
        Typeface.styleBars()
        _timeline = State(initialValue: KairoApp.openTimeline())
    }

    var body: some Scene {
        WindowGroup {
            let covered = lock.enabled && (lock.sealed || scenePhase != .active)
            RootView()
                .accessibilityHidden(covered)
                .overlay {
                    if covered { LockCover() }
                }
                .environment(timeline)
                .environment(lock)
                .preferredColorScheme(appearance.scheme)
                .task {
                    lock.sceneChanged(to: .active)
                    await timeline.refresh()
                }
                .onChange(of: scenePhase) { _, phase in
                    lock.sceneChanged(to: phase)
                    if phase == .active {
                        Task { await timeline.refresh() }
                    }
                }
                // Midnight, or the clock or time zone being set, while Kairo is open: "Today" moves on.
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
                    Task { await timeline.refresh() }
                }
        }
    }

    /// Opens the store in the app's Documents folder. `-KairoDemo YES` opens a separate demo file
    /// and paints its year, so the year map can be seen full without touching the real days.
    @MainActor
    private static func openTimeline() -> Timeline {
        let demo = UserDefaults.standard.bool(forKey: "KairoDemo")
        var file = demo ? "demo.db" : "kairo.db"
        #if DEBUG
        // UI tests name their own file, so each run starts empty and never sees the person's days.
        if let named = UserDefaults.standard.string(forKey: "KairoStore"), named.hasSuffix(".db"), !named.contains("/") {
            file = named
        }
        #endif
        do {
            let folder = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            FileSeal.seal(folder)
            let core = try Kairo.open(
                path: folder.appendingPathComponent(file).path,
                photosFolder: folder.appendingPathComponent(demo ? "demo-photos" : "day-photos").path
            )
            if demo {
                let today = DayKey.key(for: Date())
                let year = DayKey.year(of: today)
                _ = try core.fillDemoYear(year: Int32(year), throughDay: today)
                // `-KairoDemoYears 3`: three whole years before this one too, for looking back.
                let earlier = UserDefaults.standard.integer(forKey: "KairoDemoYears")
                for back in stride(from: 1, through: min(earlier, 10), by: 1) {
                    _ = try core.fillDemoYear(year: Int32(year - back), throughDay: "\(year - back)-12-31")
                }
            }
            return Timeline(core: core)
        } catch {
            return Timeline(core: nil, problem: Timeline.message(of: error))
        }
    }
}
