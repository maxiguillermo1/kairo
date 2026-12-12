import SwiftUI
import UIKit

/// How Kairo's own buttons answer a finger: at once, on the way down, before anything is saved.
/// They dim a little and, unless the person has asked for less motion, give a little.
struct PressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var lessMotion

    /// A Debug build launched with `-KairoPlainPress YES` draws no press at all. `ui-soak.sh` runs
    /// the UI tests both ways to learn whether this style gets in the way of holding a row.
    private static let plain: Bool = {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "KairoPlainPress")
        #else
        return false
        #endif
    }()

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed && !PressStyle.plain
        return configuration.label
            .opacity(pressed ? 0.7 : 1)
            .scaleEffect(pressed && !lessMotion ? 0.96 : 1)
            .animation(PressStyle.plain ? nil : .snappy(duration: 0.15), value: configuration.isPressed)
    }
}

/// Shows what went wrong, on whatever is in front. An alert hung on the root alone cannot come up
/// while a sheet covers it, so each sheet carries this too.
private struct ShowsProblems: ViewModifier {
    @EnvironmentObject private var timeline: Timeline

    func body(content: Content) -> some View {
        content.alert(
            "Something went wrong",
            isPresented: Binding(get: { timeline.problem != nil }, set: { if !$0 { timeline.problem = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(timeline.problem ?? "")
        }
    }
}

extension View {
    func showsProblems() -> some View {
        modifier(ShowsProblems())
    }

    /// Puts the keyboard away, whichever field has it.
    func endEditing() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}
