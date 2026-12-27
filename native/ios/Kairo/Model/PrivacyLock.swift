import LocalAuthentication
import Observation
import SwiftUI
import UIKit

/// The lock's cover in a window of its own, above the app's window and every sheet in it, so
/// nothing of the person's days shows while Kairo is sealed or away from the screen.
@MainActor
final class CoverWindow {
    static let shared = CoverWindow()
    private var window: UIWindow?

    func show(_ shown: Bool, lock: PrivacyLock) {
        guard shown else {
            window?.isHidden = true
            window = nil
            hideFromVoiceOver(false)
            return
        }
        // Even when there is no scene yet to put the cover in.
        hideFromVoiceOver(true)
        guard window == nil else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.backgroundColor = .systemBackground
        let host = UIHostingController(rootView: LockCover().environment(lock))
        host.view.backgroundColor = .clear
        cover.rootViewController = host
        cover.accessibilityViewIsModal = true
        cover.isHidden = false
        window = cover
        UIAccessibility.post(notification: .screenChanged, argument: cover)
    }

    /// The cover stops eyes and fingers. VoiceOver reads what is under it all the same, and a sheet
    /// left open is not inside the view the app hides from it, so the whole window is hidden.
    private func hideFromVoiceOver(_ hidden: Bool) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for other in scene.windows where other !== window {
                other.accessibilityElementsHidden = hidden
                // And each sheet over the app's view, which is a screen of its own.
                var screen = other.rootViewController
                while let shown = screen {
                    shown.view.accessibilityElementsHidden = hidden
                    screen = shown.presentedViewController
                }
            }
        }
    }
}

/// Lock with Face ID: when it is on, Kairo opens sealed and seals again whenever it leaves the
/// screen, and the picture iOS keeps for the app switcher shows nothing of the person's days.
/// iOS does the checking: Face ID, Touch ID or Optic ID, falling back to the iPhone's passcode, so
/// nobody is ever locked out of their own days by a face that isn't read.
@Observable
@MainActor
final class PrivacyLock {
    /// A UI test opens its own store, and the lock it turns on stays with that store, so it never
    /// seals another test's Kairo.
    static var key: String {
        #if DEBUG
        if let store = UserDefaults.standard.string(forKey: "KairoStore") { return "lockWithFaceID-\(store)" }
        #endif
        return "lockWithFaceID"
    }

    private(set) var enabled: Bool
    private(set) var sealed: Bool
    private var asking = false
    /// Face ID asks once on each return to Kairo. A refused or cancelled ask is not repeated by
    /// itself, because the ask's own sheet makes Kairo leave and come back to the screen.
    private var due: Bool

    init() {
        let on = UserDefaults.standard.bool(forKey: PrivacyLock.key)
        enabled = on
        sealed = on
        due = on
    }

    /// What the iPhone unlocks with, in the words its own Settings use.
    var method: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "Passcode"
        }
    }

    /// Turning the lock on asks first, so it is never on for someone who can't open it. Turning it
    /// off asks too: an unlocked phone handed to someone else must not switch it off. Nil when it
    /// worked, else the words for why not.
    func set(_ on: Bool) async -> String? {
        guard on != enabled else { return nil }
        if let failure = await ask(on ? "Lock Kairo" : "Stop locking Kairo") { return failure }
        enabled = on
        sealed = false
        UserDefaults.standard.set(on, forKey: PrivacyLock.key)
        return nil
    }

    func sceneChanged(to phase: ScenePhase) {
        guard enabled else { return }
        switch phase {
        case .background:
            sealed = true
            due = true
        case .active where due:
            due = false
            Task { await unlock() }
        default:
            break
        }
    }

    func unlock() async {
        guard sealed else { return }
        if await ask("Open your days") == nil { sealed = false }
    }

    /// Nil when the person proved it is them.
    private func ask(_ reason: String) async -> String? {
        guard !asking else { return "Already asking." }
        asking = true
        defer { asking = false }
        #if DEBUG
        if let answer = Self.testAnswer() { return answer ? nil : "Not unlocked." }
        #endif
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            return "Set a passcode for this iPhone in Settings first, then Kairo can lock."
        }
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) ? nil : "Not unlocked."
        } catch {
            return error.localizedDescription
        }
    }

    #if DEBUG
    /// A UI test can't look at Face ID, so it lists the answers in order: "yes,no" passes the first
    /// question and refuses every later one.
    private static var testAnswers: [Bool]? = ProcessInfo.processInfo.environment["KAIRO_LOCK_ANSWERS"]
        .map { $0.split(separator: ",").map { $0 == "yes" } }

    private static func testAnswer() -> Bool? {
        guard var answers = testAnswers else { return nil }
        let answer = answers.isEmpty ? false : answers.removeFirst()
        testAnswers = answers
        return answer
    }
    #endif
}

/// What shows in Kairo's place while it is sealed: nothing of the days, one way back in.
struct LockCover: View {
    @Environment(PrivacyLock.self) private var lock

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "lock.fill")
                .font(.largeTitle)
                .foregroundStyle(Color.quiet)
                .accessibilityHidden(true)
            Button {
                Task { await lock.unlock() }
            } label: {
                Text("Unlock Kairo")
                    .font(.body.weight(.medium))
                    .padding(.horizontal, Space.s)
            }
            .glassButton()
            .controlSize(.large)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
        .accessibilityElement(children: .contain)
        // VoiceOver stays on the cover and doesn't wander into the days under it.
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("lock-cover")
    }
}
