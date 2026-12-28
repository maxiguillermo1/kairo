import SwiftUI
import UIKit

/// What is half done and where the person was, held above the closed and the opened layout.
///
/// Folding an iPhone Duo swaps one layout for the other, and every view in it is made again. What a
/// view holds for itself goes with it: the words typed and not yet saved, the keyboard, the cursor,
/// how far a page was scrolled. `RootView` holds one of these, tells it when the phone folds, and
/// the views made next take up where the last ones were.
@MainActor
@Observable
final class Bookmark {
    enum Field: Hashable {
        case note, reminder, goal
    }

    /// The field that has the keyboard.
    struct Writing: Equatable {
        let day: String
        let field: Field
        /// The view that has it, so a field going away late cannot answer for the one that replaced it.
        let by: UUID
        var cursor: NSRange?
    }

    /// A day's words as typed. Every editor of the day shares it, so for the moment a fold has two,
    /// neither can save or show anything older than the other.
    @MainActor
    @Observable
    final class Draft {
        var note = ""
        /// The note as the core last gave it; nil until the day was read. A `note` unlike it was typed.
        var stored: String?
        var words: [Field: String] = [:]
        /// Fields whose words the core is keeping, so a second Return cannot add them twice.
        @ObservationIgnored var adding: Set<Field> = []
        @ObservationIgnored fileprivate var editors = 0
    }

    @ObservationIgnored private var drafts: [String: Draft] = [:]

    func draft(_ day: String) -> Draft {
        if let draft = drafts[day] { return draft }
        let draft = Draft()
        drafts[day] = draft
        return draft
    }

    func opened(_ day: String) { draft(day).editors += 1 }

    /// Half-typed words go when the last editor of a picked day does, as they always have; today's
    /// stay, since Today is only left for another tab. A fold closes one editor and opens the next, in
    /// either order, so the last is not the last until a moment later.
    func closed(_ day: String, forget: Bool) {
        draft(day).editors -= 1
        guard forget else { return }
        Task {
            try? await Task.sleep(for: .milliseconds(700))
            if let draft = drafts[day], draft.editors <= 0 { drafts[day] = nil }
        }
    }

    /// Clear All Data takes half-typed words too.
    func forgetWords() {
        for draft in drafts.values {
            draft.words = [:]
            draft.note = ""
        }
    }

    // MARK: The keyboard

    @ObservationIgnored private var writing: Writing?
    /// The field to give the keyboard back to after a fold.
    private(set) var resuming: Writing?
    @ObservationIgnored private weak var before: UIResponder?

    func keyboard(_ on: Bool, day: String, field: Field, by: UUID) {
        if on {
            writing = Writing(day: day, field: field, by: by)
        } else if writing?.by == by {
            writing = nil
        }
    }

    /// The day being written on, now or as soon as the keyboard is back.
    var writingDay: String? { (writing ?? resuming)?.day }

    /// Gives the field the keyboard and the cursor it had before the fold, when it is the one.
    /// A sheet takes a moment to rise and a row to be made, so it is asked for until it is there.
    func resume(_ day: String, _ field: Field, focus: () -> Void) async {
        guard let mine = resuming, mine.day == day, mine.field == field else { return }
        for _ in 0..<60 {
            focus()
            try? await Task.sleep(for: .milliseconds(50))
            guard !Task.isCancelled, resuming == mine else { return }
            if let now = Cursor.responder, now !== before {
                if let cursor = mine.cursor { Cursor.set(cursor, in: now) }
                break
            }
        }
        resuming = nil
    }

    // MARK: Where each page was scrolled

    /// A page's place: the row at its top and how far into it, or the distance alone.
    struct Mark: Equatable {
        var offset: CGFloat
        var row: IndexPath?
        var into: CGFloat = 0

        init(offset: CGFloat, row: IndexPath? = nil, into: CGFloat = 0) {
            self.offset = offset
            self.row = row
            self.into = into
        }

        @MainActor
        init(of page: UIScrollView) {
            offset = page.contentOffset.y + page.adjustedContentInset.top
            guard let list = page as? UICollectionView else { return }
            let edge = page.contentOffset.y + page.adjustedContentInset.top
            for path in list.indexPathsForVisibleItems.sorted() {
                guard let frame = list.layoutAttributesForItem(at: path)?.frame, frame.maxY > edge else { continue }
                row = path
                into = edge - frame.minY
                return
            }
        }

        func isNear(_ other: Mark) -> Bool {
            if let row, let theirs = other.row { return row == theirs && abs(into - other.into) < 3 }
            return abs(offset - other.offset) < 3
        }
    }

    /// The page itself is held, and weakly: a list throws its header away once it is scrolled past,
    /// and the tabs not showing have no window.
    private final class Page {
        weak var view: UIScrollView?
        init(_ view: UIScrollView) { self.view = view }
    }
    @ObservationIgnored private var pages: [String: Page] = [:]
    /// spot → where it was left, closed (false) and opened (true).
    @ObservationIgnored private var marks: [String: [Bool: Mark]] = [:]
    /// spot → where it was put after the last fold. Still there at the next fold, it was only looked at.
    @ObservationIgnored private var put: [String: Mark] = [:]
    @ObservationIgnored private var waiting: [String: Mark] = [:]

    /// One page shows one thing at a time: the year it showed before is not where it is now.
    fileprivate func keep(_ view: UIScrollView, as spot: String) {
        pages = pages.filter { $0.value.view != nil && $0.value.view !== view }
        pages[spot] = Page(view)
    }
    fileprivate func mark(for spot: String) -> Mark? { waiting[spot] }
    fileprivate func placed(_ spot: String, at mark: Mark?) {
        waiting[spot] = nil
        put[spot] = mark
    }

    // MARK: Pages opened from the calendar

    /// The year whose "Your year" is open, and the one whose picture is being shared. The calendar
    /// opens them and `RootView` shows them, so they stay open while the calendar is made again.
    var reading: YearMap?
    var sharing: YearMap?

    // MARK: The fold

    /// Called as the size class changes, while what the last layout made is still there to be read.
    func fold(opening: Bool) {
        if var now = writing {
            before = Cursor.responder
            now.cursor = before.flatMap(Cursor.range)
            resuming = now
        }
        for (spot, page) in pages {
            guard let view = page.view, view.bounds.height > 0 else { continue }
            let mark = Mark(of: view)
            // Opened and closed again without scrolling, a page goes back to exactly where it was.
            // Scrolled in between, it goes to where it was scrolled to.
            let onlyLooked = put[spot].map(mark.isNear) ?? false
            waiting[spot] = onlyLooked ? (marks[spot]?[opening] ?? mark) : mark
            marks[spot, default: [:]][!opening] = mark
        }
        put = [:]
    }
}

/// The cursor of whatever has the keyboard, read and set through UIKit: SwiftUI has no way to on
/// iOS 17, which Kairo still runs on.
@MainActor
enum Cursor {
    fileprivate static weak var found: UIResponder?

    static var responder: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.kairoHasKeyboard), to: nil, from: nil, for: nil)
        return found is UITextInput ? found : nil
    }

    static func range(in responder: UIResponder) -> NSRange? {
        guard let field = responder as? UITextInput, let chosen = field.selectedTextRange else { return nil }
        return NSRange(
            location: field.offset(from: field.beginningOfDocument, to: chosen.start),
            length: field.offset(from: chosen.start, to: chosen.end)
        )
    }

    static func set(_ range: NSRange, in responder: UIResponder) {
        guard let field = responder as? UITextInput,
              let start = field.position(from: field.beginningOfDocument, offset: range.location),
              let end = field.position(from: start, offset: range.length) else { return }
        field.selectedTextRange = field.textRange(from: start, to: end)
    }

    #if DEBUG
    /// One letter back, for the fold's tests (`DuoStage`).
    static func back(selecting: Bool) {
        guard let responder, var now = range(in: responder), now.location > 0 else { return }
        now.location -= 1
        now.length = selecting ? now.length + 1 : 0
        set(now, in: responder)
    }
    #endif
}

extension UIResponder {
    /// Sent to nobody, an action goes to whatever has the keyboard first.
    @objc fileprivate func kairoHasKeyboard() { Cursor.found = self }
}

/// In the background of something a page scrolls, tells the bookmark where that page is and puts it
/// back after a fold.
struct ScrollKeeper: UIViewRepresentable {
    let spot: String
    @Environment(Bookmark.self) private var bookmark

    func makeUIView(context: Context) -> Probe { Probe(spot: spot, bookmark: bookmark) }
    func updateUIView(_ probe: Probe, context: Context) { probe.showing(spot) }

    final class Probe: UIView {
        private var spot: String
        private let bookmark: Bookmark
        private weak var page: UIScrollView?

        init(spot: String, bookmark: Bookmark) {
            self.spot = spot
            self.bookmark = bookmark
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("made in code only") }

        /// The same page now shows something else: another year, another month.
        func showing(_ spot: String) {
            guard spot != self.spot else { return }
            self.spot = spot
            if let page { bookmark.keep(page, as: spot) }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            page = sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 as? UIScrollView }.first
            guard let page else { return }
            bookmark.keep(page, as: spot)
            guard let mark = bookmark.mark(for: spot) else { return }
            Task { await put(back: mark, spot: spot) }
        }

        /// The days are read and drawn a moment after the page is made, so it is tried until there is
        /// that much page, and stopped by a finger.
        private func put(back mark: Bookmark.Mark, spot: String) async {
            var settled = 0
            for attempt in 0..<40 {
                guard let page, page.window != nil, !page.isTracking, !page.isDragging else { break }
                page.layoutIfNeeded()
                if settle(page, on: mark, whatever: attempt > 30) { settled += 1 } else { settled = 0 }
                // Twice: a list measures its rows as it reaches them, and moves when it does.
                if settled == 2 { break }
                try? await Task.sleep(for: .milliseconds(50))
            }
            bookmark.placed(spot, at: page.map { Bookmark.Mark(of: $0) })
        }

        private func settle(_ page: UIScrollView, on mark: Bookmark.Mark, whatever: Bool) -> Bool {
            let inset = page.adjustedContentInset
            var top = mark.offset
            if let row = mark.row, let list = page as? UICollectionView {
                guard row.section < list.numberOfSections, row.item < list.numberOfItems(inSection: row.section) else { return false }
                if list.layoutAttributesForItem(at: row) == nil || !list.indexPathsForVisibleItems.contains(row) {
                    list.scrollToItem(at: row, at: .top, animated: false)
                    list.layoutIfNeeded()
                }
                guard let frame = list.layoutAttributesForItem(at: row)?.frame else { return false }
                top = frame.minY + mark.into
            }
            let most = page.contentSize.height + inset.bottom + inset.top - page.bounds.height
            guard most >= top - 1 || whatever else { return false }
            let y = min(max(0, top), max(0, most)) - inset.top
            let there = abs(page.contentOffset.y - y) < 1
            if !there { page.setContentOffset(CGPoint(x: page.contentOffset.x, y: y), animated: false) }
            return there
        }
    }
}
