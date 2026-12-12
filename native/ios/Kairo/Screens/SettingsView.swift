import SwiftUI

/// What Kairo holds and the one switch over it: Clear All Data.
struct SettingsView: View {
    @EnvironmentObject private var timeline: Timeline
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false

    private var version: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let revision = Bundle.main.object(forInfoDictionaryKey: "KairoRevision") as? String ?? ""
        return revision.isEmpty ? short : "\(short) (\(revision))"
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Your days, reminders, habits and photos are kept on this iPhone. This build sends nothing anywhere.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } header: {
                    Text("Your data")
                }

                Section {
                    Button("Clear All Data", role: .destructive) { confirming = true }
                } footer: {
                    Text("Removes every day, reminder, habit and photo from Kairo on this iPhone. Your photo library is not changed.")
                }

                Section {
                    LabeledContent("Version", value: version)
                } header: {
                    Text("About")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .confirmationDialog("Clear all data?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Clear Everything", role: .destructive) {
                    timeline.clearAll()
                    dismiss()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This cannot be undone.")
            }
        }
    }
}
