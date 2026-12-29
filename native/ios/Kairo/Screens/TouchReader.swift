import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Reads a finger over what it is the background of, with UIKit's own recognizers, beside scrolling
/// and taps and never instead of them.
///
/// SwiftUI's version of press-and-drag (a long press sequenced before a drag) took every touch on
/// the year, so the page did not scroll at all: Maxi's iPhone Duo, 2026-12-24, and then
/// `CalendarTouchTests` on an iPhone and an iPad. UIKit also says when iOS takes a touch away, so
/// nothing waits for an end that never comes.
struct TouchReader: UIViewRepresentable {
    enum Reads {
        /// A quick swipe: 1 to the left, for what comes next, and -1 to the right.
        case swipes((Int) -> Void)
        /// A press held for a moment and then moved: where the finger is, and nil once it is gone.
        case press((CGPoint?) -> Void)
    }

    let reads: Reads

    func makeUIView(context: Context) -> Probe { Probe(reads: reads) }
    func updateUIView(_ probe: Probe, context: Context) { probe.reads = reads }
    static func dismantleUIView(_ probe: Probe, coordinator: ()) { probe.stop() }

    /// Takes no touch itself. Its recognizers sit on the screen's own view, which the scroll view is
    /// inside, and hear only touches that begin over the probe.
    final class Probe: UIView, UIGestureRecognizerDelegate {
        var reads: Reads
        private var recognizers: [UIGestureRecognizer] = []

        init(reads: Reads) {
            self.reads = reads
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("made in code only") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            stop()
            let responders = sequence(first: self as UIResponder, next: \.next)
            guard window != nil, let screen = responders.lazy.compactMap({ $0 as? UIViewController }).first?.view else { return }
            switch reads {
            case .swipes:
                recognizers = [UISwipeGestureRecognizer.Direction.left, .right].map { direction in
                    let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped))
                    swipe.direction = direction
                    return swipe
                }
                #if DEBUG
                if UserDefaults.standard.bool(forKey: "KairoHears") { recognizers.append(Ear(target: nil, action: nil)) }
                #endif
            case .press:
                let press = UILongPressGestureRecognizer(target: self, action: #selector(pressed))
                press.minimumPressDuration = 0.3
                recognizers = [press]
            }
            for recognizer in recognizers {
                recognizer.delegate = self
                screen.addGestureRecognizer(recognizer)
            }
        }

        func stop() {
            for recognizer in recognizers { recognizer.view?.removeGestureRecognizer(recognizer) }
            recognizers = []
        }

        @objc private func swiped(_ swipe: UISwipeGestureRecognizer) {
            #if DEBUG
            if UserDefaults.standard.bool(forKey: "KairoHears") {
                NSLog("HEARD a swipe %d now %.3f", swipe.direction == .left ? 1 : -1, ProcessInfo.processInfo.systemUptime)
            }
            #endif
            if case .swipes(let turn) = reads { turn(swipe.direction == .left ? 1 : -1) }
        }

        @objc private func pressed(_ press: UILongPressGestureRecognizer) {
            guard case .press(let at) = reads else { return }
            switch press.state {
            case .began, .changed: at(press.location(in: self))
            default: at(nil)
            }
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            bounds.contains(touch.location(in: self))
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

#if DEBUG
/// For the touch tests only (`-KairoHears YES`): writes down every touch the calendar is given, when it
/// was made and when it came, and recognizes nothing. A first swipe has gone unanswered on GitHub's Macs
/// and never in 90 recorded ones, so the next time it happens the log has to say what the calendar was
/// given (`build.sh` prints it when a test fails).
private final class Ear: UIGestureRecognizer {
    private func say(_ what: String, _ touches: Set<UITouch>) {
        guard let touch = touches.first else { return }
        let at = touch.location(in: nil)
        NSLog("HEARD %@ made %.3f now %.3f x %.0f y %.0f", what, touch.timestamp, ProcessInfo.processInfo.systemUptime, at.x, at.y)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { say("began", touches) }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { say("moved", touches) }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        say("ended", touches)
        state = .failed
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        say("cancelled", touches)
        state = .failed
    }
}
#endif
