import SwiftUI
import UIKit

@main
struct KairoApp: App {
    @State private var timeline: Timeline
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    init() {
        _timeline = State(initialValue: KairoApp.openTimeline())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(timeline)
                .preferredColorScheme(appearance.scheme)
                .task { await timeline.refresh() }
                .onChange(of: scenePhase) { _, phase in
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
            let core = try Kairo.open(
                path: folder.appendingPathComponent(file).path,
                photosFolder: folder.appendingPathComponent(demo ? "demo-photos" : "day-photos").path
            )
            if demo {
                let today = DayKey.key(for: Date())
                _ = try core.fillDemoYear(year: Int32(DayKey.year(of: today)), throughDay: today)
            }
            return Timeline(core: core)
        } catch {
            return Timeline(core: nil, problem: Timeline.message(of: error))
        }
    }
}
