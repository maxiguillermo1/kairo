import PhotosUI
import SwiftUI

/// The day's photos, picked with the system picker, which needs no permission and hands over only
/// the photos chosen. The copies stay on this iPhone and are never synced. A row of tiles that
/// scrolls sideways, then a tile to add more; hold a photo to remove it.
struct DayPhoto: View {
    @Environment(Timeline.self) private var timeline
    let day: String

    @State private var picked: [PhotosPickerItem] = []
    @State private var saving = false

    private var paths: [String] { timeline.photos[day] ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !paths.isEmpty { SectionLabel(paths.count > 1 ? "Photos" : "Photo") }

            if paths.isEmpty {
                picker {
                    HStack(spacing: 12) {
                        AddMark()
                        // The same grey as the reminder and goal rows' empty fields beside it.
                        Text(saving ? "Saving…" : "Add photos")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: Page.row, alignment: .leading)
                    .contentShape(Rectangle())
                    .addRow()
                }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(paths.enumerated()), id: \.element) { place, path in
                            PhotoTile(path: path)
                                .accessibilityLabel("Photo \(place + 1) of \(paths.count)")
                                .contextMenu {
                                    Button("Remove Photo", systemImage: "trash", role: .destructive) {
                                        timeline.removePhoto(path, on: day)
                                    }
                                }
                                .accessibilityAction(named: "Remove Photo") { timeline.removePhoto(path, on: day) }
                        }
                        picker {
                            Image(systemName: saving ? "hourglass" : "plus")
                                .font(.title3.weight(.light))
                                .foregroundStyle(.secondary)
                                .frame(width: PhotoTile.side, height: PhotoTile.side)
                                .glass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .accessibilityLabel(saving ? "Saving" : "Add photos")
                    }
                    .padding(.vertical, 4)
                }
                .scrollClipDisabled()
            }
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            saving = true
            Task {
                var pictures: [Data] = []
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self) {
                        pictures.append(data)
                    }
                }
                if pictures.count < items.count {
                    timeline.problem = "Kairo could not read one of those photos."
                }
                await timeline.addPhotos(from: pictures, on: day)
                picked = []
                saving = false
            }
        }
    }

    private func picker<Label: View>(@ViewBuilder label: () -> Label) -> some View {
        PhotosPicker(selection: $picked, maxSelectionCount: 12, selectionBehavior: .ordered, matching: .images) {
            label()
        }
        // The label's own grays, not the app's tint.
        .buttonStyle(.plain)
        .disabled(saving)
    }
}

/// One photo, square, drawn from a small copy read off the main thread.
private struct PhotoTile: View {
    static let side: CGFloat = 116
    let path: String
    @State private var image: UIImage?
    @Environment(\.displayScale) private var scale

    var body: some View {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(Color(.tertiarySystemFill))
            .frame(width: PhotoTile.side, height: PhotoTile.side)
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .task(id: path) {
                let pixels = PhotoTile.side * scale
                let loaded = await Task.detached(priority: .userInitiated) { () -> UIImage? in
                    guard let full = UIImage(contentsOfFile: path), full.size.width > 0, full.size.height > 0 else { return nil }
                    // The short side fills the tile; the shape stays the photo's own.
                    let fit = pixels / min(full.size.width, full.size.height)
                    return full.preparingThumbnail(of: CGSize(width: full.size.width * fit, height: full.size.height * fit))
                }.value
                guard !Task.isCancelled else { return }
                image = loaded
            }
    }
}
