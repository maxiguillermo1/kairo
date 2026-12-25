import SwiftUI

/// A day's outline in Kairo 2 (Settings → Kairo 2 Look): the color still says how the day felt, and
/// the shape says how full it was. The core counts what the day holds and says how many lobes that
/// is (`kairo_core::petals`); this only draws them. 0 is the circle every day has been.
///
/// The numbers are measured from Maxi's own design film (1080 px frames, 2026-12-24), where a day
/// with n events is a shape of 2n lobes: the outline is one pure wave around the circle, its
/// valleys 36 % of the radius deep with four lobes and 24.5 % with six or eight, a valley pointing
/// up, and the lobed shape 1.155 times as wide as the circle it grows from.
enum DayShape {
    /// How far a valley dips toward the middle, as a share of the shape's radius.
    static func depth(petals: Int) -> CGFloat {
        petals < 4 ? 0 : (petals == 4 ? 0.36 : 0.245)
    }

    /// How much wider than its circle a lobed day is drawn, so it reads as the same day grown.
    static let grown: CGFloat = 1.155

    /// The outline for `petals` lobes on the circle that fills `rect`. A lobed day reaches a little
    /// past `rect`, into the space between days.
    static func path(in rect: CGRect, petals: Int) -> Path {
        let dip = depth(petals: petals)
        guard dip > 0 else { return Path(ellipseIn: rect) }
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let radius = min(rect.width, rect.height) / 2 * grown
        // Enough points that the largest day, on Today, shows no corners.
        let steps = max(72, petals * 24)
        var path = Path()
        for step in 0..<steps {
            let turn = CGFloat(step) / CGFloat(steps) * 2 * .pi
            let reach = radius * (1 - dip / 2 - dip / 2 * cos(CGFloat(petals) * turn))
            // Measured from straight up, clockwise.
            let point = CGPoint(x: center.x + reach * sin(turn), y: center.y - reach * cos(turn))
            if step == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }

    /// What VoiceOver adds to a day, since it cannot see the shape.
    static func spoken(moments: UInt32) -> String {
        moments == 0 ? "" : (moments == 1 ? "holds 1 more thing" : "holds \(moments) more things")
    }

    static let key = "dayShapes"
}

extension EnvironmentValues {
    /// Days are drawn with petals for how full they are (Settings → Day Shapes).
    @Entry var dayShapes = false
}
