// fling.swift <x> <y0> <y1> <ms>: drag from (x,y0) to (x,y1) in screen points over <ms>, then release (a fling).
import CoreGraphics
import Foundation

let a = CommandLine.arguments
let x = Double(a[1])!, y0 = Double(a[2])!, y1 = Double(a[3])!, ms = Double(a[4])!
func post(_ type: CGEventType, _ y: Double) {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?
        .post(tap: .cghidEventTap)
}
post(.leftMouseDown, y0)
let steps = 12
for i in 1...steps {
    usleep(useconds_t(ms * 1000 / Double(steps)))
    post(.leftMouseDragged, y0 + (y1 - y0) * Double(i) / Double(steps))
}
post(.leftMouseUp, y1)
