import Foundation

/// Kairo's files are sealed while the iPhone is locked: iOS Data Protection's "complete unless
/// open" class. A file Kairo already holds open, as its database, keeps working until Kairo closes
/// it, so a save in flight when the phone locks is not lost.
///
/// Set on the folder here rather than with the app-wide entitlement: the entitlement must match
/// the signing profile, and the profile Xcode makes by itself carries only the "complete" class,
/// which refused the phone build (measured on Maxi's Mac, 2026-12-14). A new file takes its
/// folder's class, so the folder is set every launch and what was already there is set once, which
/// counts as done only when every file took it. Until then each launch tries again.
enum FileSeal {
    private static let sweptKey = "fileSealSweptWhole"

    static func seal(_ folder: URL) {
        let manager = FileManager.default
        let sealed: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.completeUnlessOpen]
        try? manager.setAttributes(sealed, ofItemAtPath: folder.path)
        guard !UserDefaults.standard.bool(forKey: sweptKey) else { return }
        var whole = true
        let items = manager.enumerator(at: folder, includingPropertiesForKeys: nil) { _, _ in
            whole = false
            return true
        }
        guard let items else { return }
        while let item = items.nextObject() as? URL {
            do {
                try manager.setAttributes(sealed, ofItemAtPath: item.path)
            } catch {
                // One that went while it was being looked at has nothing left to seal.
                if manager.fileExists(atPath: item.path) { whole = false }
            }
        }
        if whole { UserDefaults.standard.set(true, forKey: sweptKey) }
    }
}
