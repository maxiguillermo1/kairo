import PhotosUI
import SwiftUI

/// One photo for the day, picked with the system picker, which needs no permission and hands over
/// only the photo chosen. The copy stays on this iPhone and is never synced.
struct DayPhoto: View {
    @EnvironmentObject private var timeline: Timeline
    let day: String

    @State private var picked: PhotosPickerItem?
    @State private var image: UIImage?
    @State private var saving = false

    private var path: String? { timeline.photos[day] }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Photo")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)

            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 340)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .accessibilityLabel("Photo for this day")
                HStack(spacing: 20) {
                    PhotosPicker("Choose another", selection: $picked, matching: .images)
                    Button("Remove", role: .destructive) { timeline.removePhoto(on: day) }
                }
                .font(.subheadline)
            } else {
                PhotosPicker(selection: $picked, matching: .images) {
                    Label(saving ? "Saving…" : "Add a photo", systemImage: "photo")
                        .font(.subheadline)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 12)
                        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .disabled(saving)
                Text("Stays on this iPhone. Never synced.")
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
            }
        }
        .task(id: path) {
            guard let path else {
                image = nil
                return
            }
            image = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: path) }.value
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
