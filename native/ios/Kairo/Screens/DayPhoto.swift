import PhotosUI
import SwiftUI

/// The day's photos, picked with the system picker, which needs no permission and hands over only
/// the photos chosen. The copies stay on this iPhone and are never synced. A section with an Add
/// Photos row, then a row of tiles that scrolls sideways; hold a photo to remove it.
struct DayPhoto: View {
    @Environment(Timeline.self) private var timeline
    @Environment(\.pages) private var pages
    let day: String

    @State private var picked: [PhotosPickerItem] = []
    @State private var saving = false

    private var paths: [String] { timeline.photos[day] ?? [] }

    var body: some View {
        Section {
            // The save runs from one row only: a section's modifiers land on every row in it.
            if paths.isEmpty {
                saves(picker(.row))
            } else {
                saves(ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(paths.enumerated()), id: \.element) { place, path in
                            PhotoTile(path: path)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel("Photo \(place + 1) of \(paths.count)")
                                .accessibilityAddTraits(.isImage)
                                .contextMenu {
                                    Button("Remove Photo", systemImage: "trash", role: .destructive) {
                                        timeline.removePhoto(path, on: day)
                                    }
                                }
                                .accessibilityAction(named: "Remove Photo") { timeline.removePhoto(path, on: day) }
                        }
                        picker(.tile)
                        .accessibilityLabel(saving ? "Saving" : "Add photos")
                    }
                    .padding(.vertical, 4)
                }
                .scrollClipDisabled())
            }
        } header: {
            if !pages { SectionTitle(paths.count > 1 ? "Photos" : "Photo") }
        }
    }

    /// The one row that saves what the picker hands over.
    private func saves(_ row: some View) -> some View {
        row
            .onChange(of: picked) { _, items in
                guard !items.isEmpty else { return }
                saving = true
                let timeline = timeline
                let clears = timeline.clears
                Task {
                    // One photo read, prepared and saved at a time, so a dozen large originals are
                    // never in memory together (e/acc's review, 2026-12-16).
                    var unread = 0
                    for item in items {
                        if let data = try? await item.loadTransferable(type: Data.self) {
                            await timeline.addPhotos(from: [data], on: day, before: clears)
                        } else {
                            unread += 1
                        }
                    }
                    if unread > 0 {
                        timeline.problem = "Kairo could not read one of those photos."
                    }
                    picked = []
                    saving = false
                }
            }
    }

    /// The Add Photos row, or the plus tile after the photos.
    private enum PickerLook { case row, tile }

    /// The system picker. Its label is a `@Sendable` closure, so it captures only these two values.
    private func picker(_ look: PickerLook) -> some View {
        let busy = saving
        let plain = pages
        return PhotosPicker(selection: $picked, maxSelectionCount: 12, selectionBehavior: .ordered, matching: .images) {
            switch look {
            case .row:
                HStack(spacing: 12) {
                    AddMark()
                    Text((busy ? "Saving…" : "Add Photos").quiet(plain))
                        .foregroundStyle(plain ? AnyShapeStyle(Color.quiet) : AnyShapeStyle(.tint))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            case .tile:
                Image(systemName: busy ? "hourglass" : "plus")
                    .font(.title3)
                    .foregroundStyle(.tint)
                    .frame(width: PhotoTile.side, height: PhotoTile.side)
                    .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .buttonStyle(.plain)
        .disabled(saving)
    }
}

/// One photo, square, drawn from a small copy read off the main thread.
private struct PhotoTile: View {
    nonisolated static let side: CGFloat = 116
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
                        .accessibilityIgnoresInvertColors()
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
