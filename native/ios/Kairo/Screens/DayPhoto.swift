import PhotosUI
import SwiftUI

/// One photo for the day, picked with the system picker, which needs no permission and hands over
/// only the photo chosen. The copy stays on this iPhone and is never synced.
struct DayPhoto: View {
    @Environment(Timeline.self) private var timeline
    let day: String

    @State private var picked: PhotosPickerItem?
    @State private var image: UIImage?
    @State private var saving = false

    private var path: String? { timeline.photos[day] }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            SectionLabel("Photo")

            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 340)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .accessibilityLabel("Photo for this day")
                HStack(spacing: 24) {
                    PhotosPicker(selection: $picked, matching: .images) {
                        Text(saving ? "Saving…" : "Choose another")
                            .frame(minHeight: Page.row)
                            .contentShape(Rectangle())
                    }
                    .disabled(saving)
                    Button(role: .destructive) { timeline.removePhoto(on: day) } label: {
                        Text("Remove")
                            .frame(minHeight: Page.row)
                            .contentShape(Rectangle())
                    }
                    .disabled(saving)
                    .accessibilityLabel("Remove photo")
                }
                .font(.subheadline)
            } else {
                PhotosPicker(selection: $picked, matching: .images) {
                    HStack(spacing: 12) {
                        AddMark()
                        Text(saving ? "Saving…" : "Add a photo")
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: Page.row, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .disabled(saving)
            }
        }
        .task(id: path) {
            guard let path else {
                image = nil
                return
            }
            let loaded = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: path) }.value
            // The day or its photo changed while this one was being read: it is no longer the one to show.
            guard !Task.isCancelled else { return }
            image = loaded
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            saving = true
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    await timeline.setPhoto(from: data, on: day)
                } else {
                    timeline.problem = "Kairo could not read that photo."
                }
                picked = nil
                saving = false
            }
        }
    }
}
