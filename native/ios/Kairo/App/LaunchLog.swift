import Foundation

/// One line per launch, written when the first screen appears, in `Documents/launch-log.jsonl`.
/// The build scripts read it to know the app reached its first screen, and when. Times only.
@MainActor
enum LaunchLog {
    private static var written = false

    static func todayDrawn() {
        guard !written else { return }
        written = true
        let at = Int(Date().timeIntervalSince1970 * 1000)
        let sinceProcessStart = Int((Date().timeIntervalSince1970 - processStart()) * 1000)
        let revision = Bundle.main.object(forInfoDictionaryKey: "KairoRevision") as? String ?? ""
        let line = "{\"v\":1,\"at\":\(at),\"app\":\"native\",\"revision\":\"\(revision)\",\"sinceProcessStartMs\":\(sinceProcessStart)}\n"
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
