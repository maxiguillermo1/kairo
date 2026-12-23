import Foundation

/// One line per launch in `Documents/launch-log.jsonl`, written once Today shows its day. The build
/// scripts read it to know the app reached Today, and when. Times only.
///
/// `sinceProcessStartMs`: iOS started the process, to Today's first frame, before its day is read.
/// `usableMs`: to the frame after today's day was read, the Today a person can use (gate 3).
/// `refreshes`: how many reads of everything had begun by then.
@MainActor
enum LaunchLog {
    private static var firstScreenMs: Int?
    private static var refreshes = 0
    /// name → ms since process start, for the steps before Today is usable, in order.
    private static var phases: [(String, Int)] = []
    private static var written = false

    static func firstScreen() {
        if firstScreenMs == nil {
            firstScreenMs = sinceProcessStart()
            phase("frame")
        }
    }

    /// A step of the first launch finished: `phases` in the line says where the time went.
    static func phase(_ name: String) {
        if !written { phases.append((name, sinceProcessStart())) }
    }

    static func refreshStarted() {
        if !written { refreshes += 1 }
    }

    /// Today's day was read. Marked on the next turn of the main queue, after the update that
    /// draws it has been handed to the screen.
    static func todayRead() {
        guard !written else { return }
        written = true
        DispatchQueue.main.async {
            MainActor.assumeIsolated { write(usable: sinceProcessStart()) }
        }
    }

    private static func write(usable: Int) {
        let at = Int(Date().timeIntervalSince1970 * 1000)
        let revision = Bundle.main.object(forInfoDictionaryKey: "KairoRevision") as? String ?? ""
        let line = "{\"v\":2,\"at\":\(at),\"app\":\"native\",\"revision\":\"\(revision)\",\"sinceProcessStartMs\":\(firstScreenMs ?? usable),\"usableMs\":\(usable),\"refreshes\":\(refreshes),\"phases\":{\(phases.map { "\"\($0.0)\":\($0.1)" }.joined(separator: ","))}}\n"
        DispatchQueue.global(qos: .utility).async {
            guard let folder = try? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true) else { return }
            let file = folder.appendingPathComponent("launch-log.jsonl")
            if let handle = try? FileHandle(forWritingTo: file) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: Data(line.utf8))
            } else {
                try? Data(line.utf8).write(to: file, options: .atomic)
            }
        }
    }

    private static func sinceProcessStart() -> Int {
        Int((Date().timeIntervalSince1970 - processStart()) * 1000)
    }

    /// When iOS started this process, from the kernel, in seconds since 1970.
    private static func processStart() -> TimeInterval {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, UInt32(name.count), &info, &size, nil, 0) == 0 else { return Date().timeIntervalSince1970 }
        let start = info.kp_proc.p_starttime
        return TimeInterval(start.tv_sec) + TimeInterval(start.tv_usec) / 1_000_000
    }
}
