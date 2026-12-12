import SwiftUI

/// Kairo's look in one place. Color belongs to the moods, so everything else is the text color at
/// two strengths, on the plain background, with space and a hairline between sections and no boxes.

/// A section's name: small, so the day's own words lead.
struct SectionLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The one mark for done: a ring, filled once the thing is done. Reminders and habits share it.
struct DoneMark: View {
    let done: Bool

    var body: some View {
        Image(systemName: done ? "checkmark.circle.fill" : "circle")
            .font(.title3.weight(done ? .regular : .light))
            .foregroundStyle(done ? Color.primary : Color.secondary)
            .accessibilityHidden(true)
    }
}

/// The mark in front of a row that adds something.
struct AddMark: View {
    var body: some View {
        Image(systemName: "plus")
            .font(.body.weight(.light))
            .foregroundStyle(.secondary)
            // As wide as `DoneMark`, so the words of every row start on one line.
            .frame(width: 24)
            .accessibilityHidden(true)
    }
}
