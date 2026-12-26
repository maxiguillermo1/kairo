# Accessibility Contract

Kairo **v0.6** accessibility should feel as calm and intentional as the visual product. Improvements must preserve visual minimalism while making core flows usable with VoiceOver, Dynamic Type, Reduce Motion, and larger touch targets.

## VoiceOver

- Icon-only controls need `accessibilityRole`, `accessibilityLabel`, and a useful hint when the outcome is not obvious.
- Modal sheets should be scoped with `accessibilityViewIsModal` and announce or focus the sheet title when opened.
- Destructive or non-obvious row actions should be available through `accessibilityActions`, not only gestures.
- Core input groups, such as mood selection, must announce current selection state.

## Dynamic Type

- Primary labels should allow scaling with bounded `maxFontSizeMultiplier` values that preserve layout.
- Settings and list rows may wrap to two lines where truncation would hide meaning.
- Normal-size layout should remain visually unchanged.

## Motion And Sensory Settings

- Respect Reduce Motion for navigation, modal, reorder, touch-scale, and calendar title motion.
- Haptics should reinforce user intent without feeling noisy; avoid haptics for passive hydration or background state changes.
- Reduced transparency and stronger contrast settings should preserve readable separators and surfaces.
- **Increase Contrast** (iOS) and high contrast text (Android) switch text to colours that meet WCAG 2.2's 4.5:1 (SC 1.4.3) on the main canvas, and the label colours on every background (`increasedContrastLight` and `increasedContrastDark` in `src/theme/systemPalettes.js`, audit row 73). The system colours are Apple's published increased-contrast values. Without the setting, light mode's secondary text is 3.44:1 on white and the system blue 4.02:1, below 4.5:1; whether to change the default palette is a product decision (audit, product-decision rows).

## Touch Targets

- Tappable controls should reach a 44pt effective target through size or `hitSlop`.
- Small visual controls may stay visually minimal if the invisible touch target is large enough and does not overlap neighboring controls.

## Automated checks (CI)

- Unit tests cover **deterministic** accessibility helpers (`src/system/accessibility.test.js`) and **MoodPicker** roles/labels (`src/components/mood/MoodPicker.test.jsx`).
- **Journal** sheet: save is **disabled with VoiceOver state** when no mood is selected (`JournalEditModal.test.jsx`) — matches Today’s guard, prevents silent no-ops on rapid taps.
- **Floating tab bar** uses shared **`DEFAULT_HIT_SLOP`** (10pt) on each tab control for a larger effective touch target without changing pill layout.
- **Contrast.** `src/theme/AppThemeContext.test.jsx` checks every text colour under Increase Contrast against 4.5:1, in light and dark, with the WCAG 2.2 formula (`src/theme/testing/contrast.js`, checked against the spec's reference values), and fails if the default palette's text contrast drops below today's.
- **Every pressable has a role and a name VoiceOver can read.** ESLint's `kairo/pressable-has-name` (`scripts/eslint/pressableHasName.cjs`) fails a `Pressable` or `Touchable` in `src` with no `accessibilityRole`, or with no `accessibilityLabel` and no text inside, unless it is hidden from VoiceOver, like a sheet's backdrop. Screens are compiled JSX, so JSX accessibility linters can't read them.

### Native Kairo

- **Apple's audit on every screen.** `native/ios/KairoUITests/AccessibilityTests.swift` runs `performAccessibilityAudit` (contrast, touch size, names, traits, Dynamic Type, cut-off text) on nineteen screens in light, dark and at the largest text. A finding fails the build unless `exception(_:)` names why it is not a fault. The audit misreads contrast near see-through surfaces, so such a finding is excused only by 4.5 to 1 measured from the element's own pixels, and at the largest size each text outside the system's bars and controls and the shared picture is measured too. Two screens have no such text, Share Year and Reminder time, and are named in the test; any other screen that measures none fails. The days of the year map are smaller than a finger: Month, Today's own month and VoiceOver reach the same days.
- **At the accessibility text sizes the six grades are six large buttons**, because a segmented control's letters never grow.
- **Quiet text is one color** (`Color.quiet`), 4.5 to 1 on every page and over every day's wash, stronger with Increase Contrast. `check_palette.py` holds it.
- **The system's settings.** Increase Contrast drops the wash. Reduce Transparency makes the paper on every sheet solid. Reduce Motion stops springs. Differentiate Without Color puts a letter in every day. Smart Invert leaves mood colors and photos as they are.

VoiceOver rotor order, live regions on device, and Reduce Motion **across all screens** still require the manual matrix below before App Store submission.

- VoiceOver tab navigation, modal open/close, settings switches, mood picker, Journal edit/delete, Calendar day edit, and Reminders actions.
- Dynamic Type at large accessibility sizes for Today, Journal, Calendar sheet, Settings, Habits, Goals, and Reminders.
- Reduce Motion enabled across tab switching, calendar navigation, sheet presentation, and drag/reorder flows.
- Increase Contrast on, in light and dark, on Today, Journal, Calendar, Settings, Habits, Goals and Reminders: text readable, no colour that fails to change.
