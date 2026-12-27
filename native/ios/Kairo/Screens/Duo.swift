import SwiftUI

/// Where the pages of the Pages look lie on the screen it is given, worked out from the window alone.
///
/// The iPhone Duo is why. Its numbers, in points, from three write-ups that measured Apple's
/// Simulator (2026-10 and 11): closed 466 × 678, open 951 × 669 or, held upright, 669 × 951. Closed and
/// open sideways, the clock and cameras stand in an 84-point column down one side, which the system
/// reports as a side inset. The fold is the middle of the whole window, not of what the column
/// leaves, and takes 40 points: nothing to read or touch goes there.
struct Spread: Equatable {
    /// The window, with what the system keeps for itself.
    let window: CGSize
    let insets: EdgeInsets

    init(_ proxy: GeometryProxy) {
        insets = proxy.safeAreaInsets
        window = CGSize(
            width: proxy.size.width + insets.leading + insets.trailing,
            height: proxy.size.height + insets.top + insets.bottom
        )
    }

    static let fold: CGFloat = 40

    /// Held upright the Duo folds across, so the pages lie one over the other. The narrowest iPad is
    /// 744 points wide and keeps them side by side.
    var stacked: Bool { window.height > window.width && window.width < 740 }

    /// The page before the fold: the left one, or the upper.
    var first: CGFloat {
        if stacked { return writing ? 0 : max(0, window.height / 2 - Spread.fold / 2 - insets.top) }
        return max(0, window.width / 2 - Spread.fold / 2 - insets.leading)
    }

    /// Upright, the keyboard covers the lower page, so while it is up the day has the whole screen.
    var writing: Bool { stacked && window.height / 2 - Spread.fold / 2 - insets.bottom < 220 }

    var gap: CGFloat { writing ? 0 : Spread.fold }

    /// The side the clock's column stands on, when there is one.
    var column: HorizontalEdge? {
        if insets.trailing >= Spread.columnAtLeast { return .trailing }
        if insets.leading >= Spread.columnAtLeast { return .leading }
        return nil
    }

    var columnWidth: CGFloat { max(insets.leading, insets.trailing) }
    private static let columnAtLeast: CGFloat = 76

    /// Closed, the Duo is shorter than any iPhone that runs beside it, so the year sits closer.
    var short: Bool { window.height < 740 }
}

/// How much room a page has, told to the screens on it.
struct PageRoom: Equatable {
    /// What a page leaves free at its end: the pill's room, or a margin where no pill lies over it.
    var foot: CGFloat = Sheet.foot
    /// Months across.
    var months = 3
    /// The year's rows and title sit closer, so the whole of it shows on a short screen.
    var tight = false
    /// Two pages are open, so a page is as high as it is and a month fits in it.
    var paired = false
}

extension EnvironmentValues {
    @Entry var pageRoom = PageRoom()
}

#if DEBUG
/// The opened Duo at its own size inside a larger Simulator, for screenshots: no tool of Apple's
/// folds the Duo Simulator from a script. `-KairoStage open`, `upright` or `closed`. It gives the
/// size, the insets and the size class; it is not the phone, and draws neither clock nor crease.
struct DuoStage: ViewModifier {
    private static let pose = UserDefaults.standard.string(forKey: "KairoStage")

    func body(content: Content) -> some View {
        switch DuoStage.pose {
        case "open": stage(content, 951, 669, EdgeInsets(top: 0, leading: 0, bottom: 34, trailing: 84), .regular)
        case "upright": stage(content, 669, 951, EdgeInsets(top: 82, leading: 0, bottom: 34, trailing: 0), .regular)
        case "closed": stage(content, 466, 678, EdgeInsets(top: 0, leading: 0, bottom: 34, trailing: 84), .compact)
        default: content
        }
    }

    private func stage(_ content: Content, _ width: CGFloat, _ height: CGFloat, _ insets: EdgeInsets, _ size: UserInterfaceSizeClass) -> some View {
        content
            .environment(\.horizontalSizeClass, size)
            .safeAreaPadding(insets)
            .frame(width: width, height: height)
            .background(Color.paper)
            .clipShape(RoundedRectangle(cornerRadius: 44, style: .continuous))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { Color.gray.ignoresSafeArea() }
    }
}
#endif
