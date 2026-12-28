import SwiftUI

/// Where the pages of the Pages look lie on the screen it is given, worked out from the window alone.
///
/// The iPhone Duo is why. Its numbers, in points, from three write-ups that measured Apple's
/// Simulator (2026-10 and 11): closed 466 × 678, open 951 × 669 or, held upright, 669 × 951. Closed and
/// open sideways, the clock and cameras stand in an 84-point column down one side, which the system
/// reports as a side inset. The fold is the middle of the whole window, not of what the column
/// leaves, and takes 40 points: nothing to read or touch goes there while the phone is partly folded.
/// iOS says where the fold is and whether it is folded, when Kairo is built with an SDK that can ask.
/// Flat, the pages come closer. Without an answer the fold is taken to be there.
struct Spread: Equatable {
    /// The window, with what the system keeps for itself.
    let window: CGSize
    let insets: EdgeInsets
    /// False only when the system says the screen has a fold and lies flat.
    let folded: Bool

    init(_ proxy: GeometryProxy) {
        insets = proxy.safeAreaInsets
        window = CGSize(
            width: proxy.size.width + insets.leading + insets.trailing,
            height: proxy.size.height + insets.top + insets.bottom
        )
        folded = Spread.isFolded(proxy)
    }

    private static func isFolded(_ proxy: GeometryProxy) -> Bool {
        #if KAIRO_FOLD
        if #available(iOS 27.1, *),
           let fold = proxy.reservedRegions(kind: .division, options: .includeInactive).first {
            return fold.isActive
        }
        #endif
        return true
    }

    private static let creased: CGFloat = 40
    private static let flat: CGFloat = 16
    /// How far apart the two pages lie, with the fold in the middle of it.
    private var fold: CGFloat { folded ? Spread.creased : Spread.flat }

    /// Held upright the Duo folds across, so the pages lie one over the other. The narrowest iPad is
    /// 744 points wide and keeps them side by side.
    var stacked: Bool { window.height > window.width && window.width < 740 }

    /// The page before the fold: the left one, or the upper.
    var first: CGFloat {
        if stacked { return writing ? 0 : max(0, window.height / 2 - fold / 2 - insets.top) }
        return max(0, window.width / 2 - fold / 2 - insets.leading)
    }

    /// Upright, the keyboard covers the lower page, so while it is up the day has the whole screen.
    var writing: Bool { stacked && window.height / 2 - fold / 2 - insets.bottom < 220 }

    var gap: CGFloat { writing ? 0 : fold }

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
/// The Duo's window at its own size inside a larger Simulator, for screenshots and for the fold's
/// tests: no tool of Apple's folds the Duo Simulator from a script or a test. `-KairoStage` names a
/// pose or several, `closed,open,upright,closed`, and with several a button at the top of the screen
/// goes to the next. Beside it are two that move the cursor back a letter and select back a letter, as
/// the arrow keys do: a UI test on iOS cannot press an arrow. The app is held by one view controller of that size and size class throughout, as the
/// phone holds it, and the insets are added the way the system adds its own, so they reach every bar
/// and list. It is not the phone: it draws neither clock nor crease, a change of pose is a cut, and a
/// sheet covers the whole Simulator.
struct DuoStage<Content: View>: View {
    enum Pose: String {
        case closed, open, upright

        var size: CGSize {
            switch self {
            case .closed: return CGSize(width: 466, height: 678)
            case .open: return CGSize(width: 951, height: 669)
            case .upright: return CGSize(width: 669, height: 951)
            }
        }

        var insets: UIEdgeInsets {
            self == .upright ? UIEdgeInsets(top: 82, left: 0, bottom: 34, right: 0) : UIEdgeInsets(top: 0, left: 0, bottom: 34, right: 84)
        }

        var width: UIUserInterfaceSizeClass { self == .closed ? .compact : .regular }
    }

    let poses: [Pose]
    let content: Content
    @State private var at = 0

    var body: some View {
        let pose = poses[at % poses.count]
        Held(content: content, pose: pose)
            .frame(width: pose.size.width, height: pose.size.height)
            .clipShape(RoundedRectangle(cornerRadius: 44, style: .continuous))
        // At the foot of the screen when it folds, where the keyboard covers it as it does the phone.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: poses.count > 1 ? .bottom : .center)
        .onChange(of: at, initial: true) { _, _ in
            if poses.count > 1 { StageButton.shared.show("Pose \(pose.rawValue)") { at += 1 } }
        }
        // Under the keyboard the stage stays where it is, and the app inside makes room, as on a phone.
        .ignoresSafeArea(.keyboard)
        .background { Color.gray.ignoresSafeArea() }
    }

    private struct Held: UIViewControllerRepresentable {
        let content: Content
        let pose: Pose

        func makeUIViewController(context: Context) -> UIHostingController<Content> {
            let host = UIHostingController(rootView: content)
            take(host)
            return host
        }

        func updateUIViewController(_ host: UIHostingController<Content>, context: Context) {
            host.rootView = content
            take(host)
        }

        private func take(_ host: UIHostingController<Content>) {
            host.traitOverrides.horizontalSizeClass = pose.width
            host.additionalSafeAreaInsets = pose.insets
        }
    }
}

/// The button that folds the stage, in a window of its own: over any sheet, and never the window that
/// has the keyboard, so pressing it takes nothing from what is being typed.
@MainActor
private final class StageButton {
    static let shared = StageButton()

    private final class Above: UIWindow {
        override var canBecomeKey: Bool { false }
    }

    private var window: Above?
    private let button = UIButton(type: .system)
    private var act: () -> Void = {}

    func show(_ name: String, act: @escaping () -> Void) {
        self.act = act
        button.setTitle(name, for: .normal)
        guard window == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let above = Above(windowScene: scene)
        above.frame = CGRect(x: 24, y: 40, width: 300, height: 44)
        above.windowLevel = .alert + 2
        let holder = UIViewController()
        above.rootViewController = holder
        button.frame = CGRect(x: 0, y: 0, width: 200, height: 44)
        button.accessibilityIdentifier = "stage-next"
        button.addAction(UIAction { [weak self] _ in self?.act() }, for: .touchUpInside)
        holder.view.addSubview(button)
        above.isHidden = false
        window = above
        add("stage-back", at: 208, to: holder.view) { Cursor.back(selecting: false) }
        add("stage-select", at: 256, to: holder.view) { Cursor.back(selecting: true) }
    }

    private func add(_ name: String, at x: CGFloat, to view: UIView, act: @escaping () -> Void) {
        let arrow = UIButton(type: .system)
        arrow.setTitle(name == "stage-back" ? "←" : "⇧←", for: .normal)
        arrow.frame = CGRect(x: x, y: 0, width: 44, height: 44)
        arrow.accessibilityIdentifier = name
        arrow.addAction(UIAction { _ in act() }, for: .touchUpInside)
        view.addSubview(arrow)
    }
}

/// Notes in a file that a screen's content, not its title or a spinner, has been drawn, so a
/// screenshot is taken of that and never of a wait (`screenshots.sh`).
enum Shown {
    @MainActor private static var noted: Set<String> = []

    @MainActor
    static func note(_ what: String) {
        guard noted.insert(what).inserted, let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let file = folder.appendingPathComponent("shown.txt")
        let had = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        try? (had + what + "\n").write(to: file, atomically: true, encoding: .utf8)
    }
}
#endif

extension View {
    /// This, or in a Debug build asked for it, this on the Duo's stage.
    @ViewBuilder
    func onDuoStage() -> some View {
        #if DEBUG
        let poses = (UserDefaults.standard.string(forKey: "KairoStage") ?? "").split(separator: ",")
            .compactMap { DuoStage<Self>.Pose(rawValue: String($0)) }
        if poses.isEmpty { self } else { DuoStage(poses: poses, content: self) }
        #else
        self
        #endif
    }

    /// In a Debug build, notes that this has been drawn (`Shown`).
    @ViewBuilder
    func notesShown(_ what: String) -> some View {
        #if DEBUG
        onAppear { Shown.note(what) }
        #else
        self
        #endif
    }
}
