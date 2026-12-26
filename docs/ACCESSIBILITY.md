# Accessibility Contract

Kairo's accessibility should feel as calm and intentional as the visual product. Improvements must preserve visual minimalism while making core flows usable with VoiceOver, Dynamic Type, Reduce Motion, and larger touch targets.

## VoiceOver

- Icon-only controls need a role, a label, and a useful hint when the outcome is not obvious.
- A sheet keeps VoiceOver inside it and announces or focuses its title when opened.
- Destructive or non-obvious row actions are available as accessibility actions, not only gestures.
- Core input groups, such as mood selection, must announce current selection state.

## Dynamic Type

- Primary labels scale with the text size, within bounds that preserve layout.
- Settings and list rows may wrap to two lines where truncation would hide meaning.
- Normal-size layout should remain visually unchanged.

## Motion And Sensory Settings

- Respect Reduce Motion for navigation, modal, reorder, touch-scale, and calendar title motion.
- Haptics should reinforce user intent without feeling noisy; avoid haptics for passive hydration or background state changes.
- Reduced transparency and stronger contrast settings should preserve readable separators and surfaces.
- **Increase Contrast** switches text to colors that meet WCAG 2.2's 4.5 to 1 on every page, and drops the wash.

## Touch Targets

- Tappable controls reach a 44pt effective target.
- Small visual controls may stay visually minimal if the invisible touch target is large enough and does not overlap neighboring controls.

## Automated checks (CI)

- **Apple's audit on every screen.** `native/ios/KairoUITests/AccessibilityTests.swift` runs `performAccessibilityAudit` (contrast, touch size, names, traits, Dynamic Type, cut-off text) on nineteen screens in light, dark and at the largest text. A finding fails the build unless `exception(_:)` names why it is not a fault. The audit misreads contrast near see-through surfaces, so such a finding is excused only by 4.5 to 1 measured from the element's own pixels, and at the largest size each text outside the system's bars and controls and the shared picture is measured too. Two screens have no such text, Share Year and Reminder time, and are named in the test; any other screen that measures none fails. The days of the year map are smaller than a finger: Month, Today's own month and VoiceOver reach the same days.
- **At the accessibility text sizes the six grades are six large buttons**, because a segmented control's letters never grow.
- **Quiet text is one color** (`Color.quiet`), 4.5 to 1 on every page and over every day's wash, stronger with Increase Contrast. `check_palette.py` holds it.
- **The system's settings.** Increase Contrast drops the wash. Reduce Transparency makes the paper on every sheet solid. Reduce Motion stops springs. Differentiate Without Color puts a letter in every day. Smart Invert leaves mood colors and photos as they are.

VoiceOver rotor order, live regions on device, and Reduce Motion **across all screens** still require the manual matrix below before App Store submission.

- VoiceOver tab navigation, modal open/close, settings switches, mood picker, Journal edit/delete, Calendar day edit, and Reminders actions.
- Dynamic Type at large accessibility sizes for Today, Journal, Calendar sheet, Settings, Habits, Goals, and Reminders.
- Reduce Motion enabled across tab switching, calendar navigation, sheet presentation, and drag/reorder flows.
- Increase Contrast on, in light and dark, on Today, Journal, Calendar, Settings, Habits, Goals and Reminders: text readable, no colour that fails to change.
