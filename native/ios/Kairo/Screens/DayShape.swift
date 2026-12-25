import SwiftUI

/// A day's outline when Day Shapes is on (Settings): the color still says how the day felt, and the
/// shape says how full it was. The core counts what the day holds and says how many petals that
/// is (`kairo_core::petals`); this only draws them. 0 petals is the circle every day has been.
enum DayShape {
    /// How far a petal's valley dips toward the middle, as a share of the radius. Fewer petals dip
    /// deeper, so three read as three and eight still read as a flower at a year's size.
    static func depth(petals: Int) -> CGFloat {
        petals < 3 ? 0 : min(0.36, 1.25 / CGFloat(petals))
    }

    /// One smooth wave around the circle, a petal pointing up, touching the square it is drawn in.
    static func path(in rect: CGRect, petals: Int) -> Path {
        let dip = depth(petals: petals)
        guard dip > 0 else { return Path(ellipseIn: rect) }
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let radius = min(rect.width, rect.height) / 2
        // Enough points that the largest day, on Today, shows no corners.
        let steps = max(72, petals * 24)
        var path = Path()
        for step in 0..<steps {
            let turn = CGFloat(step) / CGFloat(steps) * 2 * .pi
            let reach = radius * (1 - dip / 2 + dip / 2 * cos(CGFloat(petals) * turn))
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
