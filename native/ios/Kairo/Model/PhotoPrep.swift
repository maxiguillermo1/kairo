import Foundation
import ImageIO
import UIKit

/// Turns a picked photo into what Kairo keeps: a JPEG drawn from the pixels, upright, with a long
/// edge of at most 2,048 points and none of the original's metadata (decision 24).
enum PhotoPrep {
    static let maxEdge = 2048

    /// Removes copies an earlier run was closed on before the day had them. Only ones older than this
    /// launch: a photo picked now is being kept.
    static func sweep(before launch: Date) {
        let files = FileManager.default
        let made: Set<URLResourceKey> = [.creationDateKey]
        let left = (try? files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: Array(made))) ?? []
        for file in left where file.lastPathComponent.hasPrefix("picked-") {
            if let date = try? file.resourceValues(forKeys: made).creationDate, date < launch {
                try? files.removeItem(at: file)
            }
        }
    }

    /// Writes the copy to a temporary file and returns it, or nil when the data is not a picture.
    static func jpegCopy(of data: Data) -> URL? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
        ]
        guard let scaled = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let jpeg = UIImage(cgImage: scaled).jpegData(compressionQuality: 0.8) else { return nil }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("picked-\(UUID().uuidString).jpg")
        do {
            try jpeg.write(to: file, options: .atomic)
            return file
        } catch {
            return nil
        }
    }
}
