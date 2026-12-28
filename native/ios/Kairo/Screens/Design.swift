import SwiftUI

/// Kairo's design system in one place. Kairo is built from the system's own parts, so it reads as
/// an iPhone app (Maxi, 2026-12-17: closest to Settings and Reminders):
///
/// - Type: San Francisco at the system's text styles, following Dynamic Type.
/// - Structure: a day is an inset grouped `List` (`DayEditor`); a page that is not a list sets its
///   rows on one rounded surface (`RowGroup`).
/// - Controls: the system's own. The mood is a segmented control; reminders take Reminders' circle
///   and New Reminder row; everything tappable takes the app's tint.
/// - Color: the moods' colors are the only color in the content, so the year carries it. Habits
///   done, goals' rings and add rows use the one tint.
/// - Gradient: one, and it means something: the day's own color falling from the top of its page
///   (`DayWash`). A day with no mood has none.
/// - Transparency: a row is a thin veil (`Color.veil`), so the day's color shows through it, and a
///   day opened as a sheet leaves the sheet's glass showing the year behind.
/// - Glass (Maxi, 2026-12-23: a lot, never forced): what you touch and what floats. The system's
///   bars, sheets and segmented control, the habit chips, and the press-and-drag preview. Rows and
///   words are never glass, and glass never sits on glass.

/// One set of page margins, so every screen's edges line up when you move between them.
enum Page {
    static let margin: CGFloat = 20
    /// The compact sizes (Maxi, 2026-12-12: smaller, simpler). A row is a line of text with air
    /// around it; a control is just taller than its letters. Text sizes still follow the
    /// person's own setting, and every size grows with it.
    static let control: CGFloat = 32
    static let chip: CGFloat = 28
    /// The smallest a thing a finger aims at may be, whatever it looks like (HIG, 44 points).
    /// Reached with `reach`, never by drawing the thing bigger.
    static let target: CGFloat = 44
}

/// The spacing scale, for new layout. Older views still carry literal spacings (e/acc counted about
/// a hundred); move one onto the scale when you touch it, not all at once.
enum Space {
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
}

/// Kairo's motion: quick, physical, interruptible, and none at all when the person asks for less.
enum Motion {
    /// A choice moving from one place to another: the picked grade, a chip turning done.
    static let select = Animation.snappy(duration: 0.3, extraBounce: 0.06)
    /// Content settling after a change of place: a year stepping, a sheet's preview resizing.
    static let settle = Animation.smooth(duration: 0.35)

    /// `animation`, or none when Reduce Motion is on.
    static func unless(_ reduced: Bool, _ animation: Animation) -> Animation? {
        reduced ? nil : animation
    }
}

/// The one mark for done: a ring, filled once the thing is done.
struct DoneMark: View {
    @Environment(\.pages) private var pages
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    let done: Bool

    var body: some View {
        if pages { page } else { circle }
    }

    /// In Pages, a small ring that fills with ink.
    private var page: some View {
        Circle()
            .fill(Color(.label).opacity(done ? 1 : 0))
            .overlay { Circle().strokeBorder(Color(.label), lineWidth: 1.5) }
            .frame(width: 10, height: 10)
            // Beside words, its middle is on theirs.
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
            .animation(lessMotion ? nil : .spring(duration: 0.3, bounce: 0.3), value: done)
            .accessibilityHidden(true)
    }

    private var circle: some View {
        // Reminders' own circle, hollow until done, then filled in the app's tint. Its line is 3 to 1
        // on the page, which a control's outline needs to be seen (WCAG 2.2, 1.4.11).
        Image(systemName: done ? "checkmark.circle.fill" : "circle")
            .font(.body.weight(.light))
            .foregroundStyle(done ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.primary.opacity(0.45)))
            .accessibilityHidden(true)
    }
}

/// The mark in front of a row that adds something.
struct AddMark: View {
    @Environment(\.pages) private var pages

    var body: some View {
        if pages {
            Text("+").foregroundStyle(Color.quiet).frame(width: 10).accessibilityHidden(true)
        } else {
            mark
        }
    }

    private var mark: some View {
        // Reminders' New Reminder mark, in the app's tint.
        Image(systemName: "plus.circle.fill")
            .font(.body)
            .foregroundStyle(.tint)
            .accessibilityHidden(true)
    }
}

/// The last row of a list that grows: the add mark and a field whose Return adds what was typed. At
/// the accessibility text sizes it wraps, so its words are never cut off; at the others it is one
/// line, because a wrapping field measured itself two lines tall on a sheet. `add` answers whether the core kept
/// the words; they stay in the field until it has.
struct AddField: View {
    let prompt: String
    let name: String
    let identifier: String
    let day: String
    let field: Bookmark.Field
    let add: (String) async -> Bool
    @Environment(Bookmark.self) private var bookmark
    @State private var me = UUID()
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.pages) private var pages
    @FocusState private var focused: Bool

    /// The words as typed, held above the layout, so a fold does not lose them.
    private var draft: String {
        get { bookmark.draft(day).words[field] ?? "" }
        nonmutating set { bookmark.draft(day).words[field] = newValue }
    }

    var body: some View {
        HStack(spacing: Space.m) {
            AddMark()
            TextField(name, text: Binding(get: { draft }, set: { draft = $0 }), prompt: Text(prompt.quiet(pages)).foregroundStyle(pages ? AnyShapeStyle(Color.quiet) : AnyShapeStyle(.tint)), axis: textSize.isAccessibilitySize ? .vertical : .horizontal)
                .lineLimit(1...4)
                .submitLabel(.done)
                .focused($focused)
                .accessibilityLabel(name)
                .accessibilityIdentifier(identifier)
                // A field that wraps takes Return as a new line, so the new line is the Return.
                .onChange(of: draft) { _, text in
                    guard text.contains(where: \.isNewline) else { return }
                    draft = text.split(whereSeparator: \.isNewline).joined(separator: " ")
                    focused = false
                    keep()
                }
                .onSubmit(keep)
                .onChange(of: focused) { _, on in bookmark.keyboard(on, day: day, field: field, by: me) }
                .task(id: bookmark.resuming) { await bookmark.resume(day, field) { focused = true } }
        }
        // The whole row is the field: its words alone are 20 points tall.
        .wholeRow { focused = true }
    }

    private func keep() {
        let held = bookmark.draft(day)
        guard !held.adding.contains(field) else { return }
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else {
            draft = ""
            return
        }
        held.adding.insert(field)
        Task {
            if await add(words) { held.words[field] = "" }
            held.adding.remove(field)
        }
    }
}

/// Lays its views out in rows, left to right, starting a new row when the next one does not fit.
/// The habit chips sit in one, as in the first Kairo.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                y += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

/// Light, dark, or whatever the iPhone is set to. Kept on this phone in UserDefaults.
enum Appearance: String, CaseIterable {
    case system, light, dark

    static let key = "appearance"

    var scheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    var name: String {
        switch self {
        case .system: return "Match iPhone"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }
}

/// A sun or a moon: a tap turns the app to the other one.
struct AppearanceToggle: View {
    @AppStorage(Appearance.key) private var chosen = Appearance.system
    @Environment(\.colorScheme) private var showing

    var body: some View {
        let dark = showing == .dark
        Button {
            chosen = dark ? .light : .dark
        } label: {
            Image(systemName: dark ? "sun.max" : "moon")
                .font(.footnote.weight(.medium))
                // The sun becomes the moon in place, as the system's own symbols change.
                .contentTransition(.symbolEffect(.replace))
                .frame(width: Page.control, height: Page.control)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(dark ? "Light mode" : "Dark mode")
        .sensoryFeedback(.selection, trigger: chosen)
    }
}

extension Color {
    /// Text that comes second: 4.5 to 1 on every page Kairo draws, which the system's secondary gray
    /// is not (3.4 to 1 on white), and stronger with Increase Contrast. `check_palette.py` reads
    /// `quietStrength` and holds it over every day's wash.
    static let quiet = Color(UIColor { traits in
        UIColor.label.resolvedColor(with: traits).withAlphaComponent(traits.accessibilityContrast == .high ? 0.8 : quietStrength)
    })
    static let quietStrength: CGFloat = 0.6

    /// What cannot be undone: the system's red, deepened in light and lifted in dark until its words
    /// read at 4.5 to 1, which the system's own is just short of.
    static let alarm = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.45, blue: 0.43, alpha: 1) : UIColor(red: 0.78, green: 0.05, blue: 0.09, alpha: 1)
    })

    /// A row's surface: the text color, very thin, so what is under the row shows through it.
    static let veil = Color.primary.opacity(0.05)

    /// Kairo 2 (decision 28): gray paper under every page and near-white sheets on it, so the moods
    /// are the only color on a screen. In dark, the same step up from page to sheet.
    static let paper = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.055, green: 0.055, blue: 0.06, alpha: 1) : UIColor(red: 0.957, green: 0.957, blue: 0.957, alpha: 1)
    })
    static let sheet = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.11, green: 0.11, blue: 0.118, alpha: 1) : UIColor(red: 0.988, green: 0.988, blue: 0.988, alpha: 1)
    })
}

extension String {
    /// Kairo 2 sets its titles and names in lowercase. VoiceOver reads them the same.
    func quiet(_ two: Bool) -> String { two ? lowercased() : self }
}

/// A row's surface: a veil over the day's color, or in Kairo 2 a sheet on the paper.
struct RowPaper: View {
    @Environment(\.kairoTwo) private var two
    @Environment(\.pages) private var pages

    // In Pages a row is written on the paper itself.
    var body: some View { pages ? Color.clear : (two ? Color.sheet : Color.veil) }
}

/// In Kairo 2, a screen that scrolls lies on the paper. Otherwise it is left as the system sets it.
struct OnPaper: ViewModifier {
    @Environment(\.kairoTwo) private var two

    func body(content: Content) -> some View {
        content
            .scrollContentBackground(two ? .hidden : .automatic)
            .background { if two { Color.paper.ignoresSafeArea() } }
    }
}

/// A plain list's row, which in Kairo 2 is the paper itself.
struct PaperRow: ViewModifier {
    @Environment(\.kairoTwo) private var two

    func body(content: Content) -> some View {
        content.listRowBackground(two ? Color.paper : nil)
    }
}

/// The page under a day: its color falling from the top and gone before the middle, so it says how
/// the day was and leaves the rest of the page clear to read. None until the day has a mood, and
/// none with Increase Contrast. On a sheet the paper is thin, so the year behind is a tint of color
/// under the words and not a pattern through them (seen in run 51453537913's screenshots).
struct DayWash: View {
    @Environment(\.moodPalette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var lessMotion
    @Environment(\.kairoTwo) private var two
    let mood: MoodGrade?
    var onSheet = false

    /// How strong the color is at the very top. `check_palette.py` reads these two and holds the
    /// date and the section names to them.
    static let lightStrength = 0.20
    static let darkStrength = 0.20

    var body: some View {
        ZStack {
            if onSheet { SheetPaper() } else if two { Color.paper } else { Color(.systemBackground) }
            // In Kairo 2 the day's color is in its shape, and the page stays paper.
            if let mood, contrast != .increased, !two {
                let color = mood.washColor(in: palette)
                LinearGradient(
                    stops: [
                        .init(color: color.opacity(scheme == .dark ? DayWash.darkStrength : DayWash.lightStrength), location: 0),
                        .init(color: color.opacity(0), location: 0.45),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                // A new grade is a new wash, so one color fades into the next.
                .id(mood)
                .transition(.opacity)
            }
        }
        .animation(lessMotion ? nil : Motion.settle, value: mood)
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

/// Thin paper on a sheet's glass, so what is behind tints it and is never read through the words on
/// it: over clear glass, Today's words showed between the habits' (seen in the audit's pictures).
/// Solid with Reduce Transparency.
struct SheetPaper: View {
    @Environment(\.accessibilityReduceTransparency) private var lessGlass
    @Environment(\.kairoTwo) private var two

    var body: some View {
        (two ? Color.paper : Color(.systemBackground)).opacity(lessGlass ? 1 : 0.8).ignoresSafeArea()
    }
}

/// Glass shapes that sit close together, drawn in one pass, as the system asks for them to be.
struct GlassGroup<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        if #available(iOS 26.0, *) {
            // No spacing: near shapes stay themselves and do not flow into one another.
            GlassEffectContainer(spacing: 0) { content() }
        } else {
            content()
        }
    }
}

/// Liquid Glass for what you touch and what floats (iOS 26 and later). What you read stays plain,
/// as Apple's guidance asks. Before iOS 26 the same shapes take a quiet system fill.
extension View {
    @ViewBuilder
    func glass<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = true) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(Glass.regular.tint(tint).interactive(interactive), in: shape)
        } else {
            background(tint ?? Color(.tertiarySystemFill), in: shape)
        }
    }
}

extension View {
    /// A button in Liquid Glass (iOS 26 and later), the system's own: it lights where it is touched
    /// and morphs with its neighbors. `prominent` fills it with `tint`, for the one action a
    /// screen is for. Before iOS 26, the system's bordered buttons.
    @ViewBuilder
    func glassButton(prominent: Bool = false, tint: Color? = nil) -> some View {
        if #available(iOS 26.0, *) {
            if prominent {
                buttonStyle(.glassProminent).tint(tint)
            } else {
                buttonStyle(.glass).tint(tint)
            }
        } else {
            if prominent {
                buttonStyle(.borderedProminent).tint(tint)
            } else {
                buttonStyle(.bordered).tint(tint)
            }
        }
    }

    /// Kairo's list (Maxi, 2026-12-18 and 2026-12-23: compact, small, tighter still): inset groups
    /// set close together, their rows a veil over whatever page the host lays under, text a size down. A one-line row
    /// is exactly one touch target tall. The rows' veil and insets are `quietRows()`, set where the
    /// rows are made; a section's name is a `SectionTitle`.
    func compactList() -> some View {
        listStyle(.insetGrouped)
            .listSectionSpacing(Space.xs)
            .contentMargins(.top, Space.xs, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, Page.target)
            .environment(\.defaultMinListHeaderHeight, 0)
            .scrollContentBackground(.hidden)
            .font(.subheadline)
    }

    /// Rows on a veil over the page. The insets are given because the system's own add
    /// to the row's height: rows asked to be 40 points were drawn 52 (measured, run 51270706645).
    func quietRows() -> some View {
        listRowBackground(RowPaper())
            .listRowInsets(EdgeInsets(top: 6, leading: Space.l, bottom: 6, trailing: Space.l))
    }

    /// A list on a sheet: its page is `SheetPaper`.
    func onSheetPaper() -> some View {
        scrollContentBackground(.hidden).background { SheetPaper() }
    }

    /// A row whose field is smaller than a finger: a tap anywhere on it does what the field does.
    /// 32 points and the row's insets make one touch target.
    func wholeRow(_ act: @escaping () -> Void) -> some View {
        frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture(perform: act)
    }

    /// A section's name row, close over the rows it names.
    func headerRow() -> some View {
        textCase(nil)
            .listRowInsets(EdgeInsets(top: 6, leading: Space.l, bottom: 5, trailing: Space.l))
    }

    /// Answers a finger across `Page.target` without changing what the eye sees or where anything
    /// sits: the hit area reaches past the drawn height, above and below, and the layout does not
    /// move. `limit` caps the reach where a neighbor is closer, so two hit areas meet and never
    /// overlap.
    func reach(from height: CGFloat, limit: CGFloat = .infinity) -> some View {
        let out = min(max(0, (Page.target - height) / 2), limit)
        return padding(.vertical, out)
            .contentShape(Rectangle())
            .padding(.vertical, -out)
    }
}

/// A section's name in a list: small and gray, so the rows under it lead.
struct SectionTitle: View {
    @Environment(\.kairoTwo) private var two
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text.quiet(two))
            .font(.footnote.weight(.semibold))
            // Its own gray: a list already grays its headers, and `.secondary` there grays the gray,
            // which left these names close to invisible.
            .foregroundStyle(Color.quiet)
            .headerRow()
    }
}

/// A chip: clear glass until its thing is done, then glass filled with the tint. What sits on the tint is the
/// page's own color, because the tint is near black in light and near white in dark.
/// On a sheet, which is glass already, the same shapes are plain fills.
struct ChipLook: ViewModifier {
    @Environment(\.onGlass) private var onGlass
    @Environment(\.pages) private var pages
    @Environment(\.kairoTwo) private var two
    let filled: Bool

    func body(content: Content) -> some View {
        if pages {
            // Ink when done, white until then.
            content
                .foregroundStyle(filled ? Color(.systemBackground) : Color(.label))
                .padding(.horizontal, 14)
                .frame(minHeight: 32)
                .background(filled ? Color(.label) : Color.card, in: Capsule())
                .reach(from: 32, limit: 4)
        } else {
            classic(content)
        }
    }

    private func classic(_ content: Content) -> some View {
        let chip = content
            .foregroundStyle(filled ? Color(.systemBackground) : Color(.label))
            .padding(.horizontal, 10)
            .frame(minHeight: Page.chip)
        return Group {
            // Kairo 2 has no glass in the page: a chip is ink when done and a quiet fill until then.
            if onGlass || two {
                chip.background(filled ? AnyShapeStyle(.tint) : AnyShapeStyle(Color(.tertiarySystemFill)), in: Capsule())
            } else {
                chip.glass(in: Capsule(), tint: filled ? .accentColor : nil)
            }
        }
        .reach(from: Page.chip, limit: chipReach)
    }
}

extension EnvironmentValues {
    /// The page underneath is glass, so nothing on it should be.
    @Entry var onGlass = false
}

/// A day's mood as a circle in its color with its letter, or a faint empty circle. The one badge
/// every list uses; it grows with the text, so "A+" set very large still sits inside.
struct MoodBadge: View {
    @Environment(\.moodPalette) private var palette
    @Environment(\.pages) private var pages
    @ScaledMetric(relativeTo: .subheadline) private var side: CGFloat = 26
    let mood: MoodGrade?
    /// How many pages deep the day is, in the Pages look.
    var depth = 0

    var body: some View {
        if pages, let mood {
            DayPage(mood: mood, pages: depth, side: side + 12)
        } else if let mood {
            Text(mood.letter)
                .font(.caption.weight(.bold))
                .foregroundStyle(mood.inkOnBloom(in: palette))
                .frame(width: side, height: side)
                .background(mood.bloom(in: palette), in: Circle())
                // The color is the meaning, so Smart Invert leaves it.
                .accessibilityIgnoresInvertColors()
        } else {
            Circle()
                .fill(Color.primary.opacity(DayPaint.emptyDayOpacity))
                .frame(width: side, height: side)
        }
    }
}
