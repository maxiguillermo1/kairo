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

    /// See `PageRoom.head`.
    var head: CGFloat { insets.top < 20 ? 20 : Sheet.head }

    /// Closed, the Duo is shorter than any iPhone that runs beside it, so the year sits closer.
    var short: Bool { window.height < 740 }
}

/// How much room a page has, told to the screens on it.
struct PageRoom: Equatable {
    /// What a page leaves free at its end: the pill's room, or a margin where no pill lies over it.
    var foot: CGFloat = Sheet.foot
    /// Over the title: more where no clock stands above it, only the screen's rounded corner.
    var head: CGFloat = Sheet.head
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
/// The Duo's window at its own size inside a larger Simulator, for screenshots: no tool of Apple's
/// folds the Duo Simulator from a script. `-KairoStage open`, `upright` or `closed`. The app is held
/// by a view controller of that size with that size class, and the insets are added the way the
/// system adds its own, so they reach every bar and list. It is not the phone: it draws neither clock
/// nor crease, and a sheet covers the whole Simulator.
private struct DuoStage<Content: View>: UIViewControllerRepresentable {
    let content: Content
    let insets: UIEdgeInsets
    let width: UIUserInterfaceSizeClass

    func makeUIViewController(context: Context) -> UIHostingController<Content> {
        let host = UIHostingController(rootView: content)
        host.traitOverrides.horizontalSizeClass = width
        host.additionalSafeAreaInsets = insets
        return host
    }

    func updateUIViewController(_ host: UIHostingController<Content>, context: Context) {
        host.rootView = content
    }
}
#endif

extension View {
    /// This, or in a Debug build asked for it, this on the Duo's stage.
    @ViewBuilder
    func onDuoStage() -> some View {
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "KairoStage") {
        case "open": staged(951, 669, UIEdgeInsets(top: 0, left: 0, bottom: 34, right: 84), .regular)
        case "upright": staged(669, 951, UIEdgeInsets(top: 82, left: 0, bottom: 34, right: 0), .regular)
        case "closed": staged(466, 678, UIEdgeInsets(top: 0, left: 0, bottom: 34, right: 84), .compact)
        default: self
        }
        #else
        self
        #endif
    }

    #if DEBUG
    private func staged(_ width: CGFloat, _ height: CGFloat, _ insets: UIEdgeInsets, _ size: UIUserInterfaceSizeClass) -> some View {
        DuoStage(content: self, insets: insets, width: size)
            .frame(width: width, height: height)
            .clipShape(RoundedRectangle(cornerRadius: 44, style: .continuous))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { Color.gray.ignoresSafeArea() }
    }
    #endif
}
