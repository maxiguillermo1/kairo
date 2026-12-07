## Kairo perf libraries (curated)

This file is intentionally strict: **only** libraries with clear benefit and low risk are considered for adoption. Kairo runs as its own development build (`docs/DECISIONS.md` § 16), so Expo Go no longer limits the choice. A library must pass `npm run check:deps` for the installed SDK and the iOS build workflow. The Expo Go column below records how each was judged when that was the rule.

### Current baseline assumptions
- Expo SDK: **58** (`expo` ~58)
- RN: **0.88**
- React: **19.3**
- Navigation: **React Navigation v7**, `native-stack` already in use
- List perf:
  - Calendar month timeline uses **FlashList**.
  - Journal timeline defaults to **`FlashList`** as well (`JOURNAL_LIST_IMPL === 'flashlist'` in `src/features/journal/screens/JournalScreen.jsx`; set to **`'flatlist'`** locally if you need a regression comparison).

---

## Decision table

| Library | Kairo-specific problem it solves | Expo Go compatible? | Risk | Bundle/runtime cost | Integration surface | Expected impact | Adopt now? | “No new library” alternative |
|---|---|---:|---|---|---|---|---:|---|
| `@shopify/flash-list` | Smooth scrolling + lower memory for **large, unbounded lists** (Journal + Calendar month timeline) | **YES** (Expo docs: [FlashList](https://docs.expo.dev/versions/latest/sdk/flash-list/)) | Low | Low (already in deps) | Small | Med→High (long Journal + Calendar timeline) | **YES** (**in production layout**) | Tune `FlatList` (`removeClippedSubviews`, memoized rows); see `JournalScreen` constant for swap |
| `@react-navigation/native-stack` (already used) | Native transitions + better perf vs JS stack | YES (already running) | Low | None (status quo) | None | Med | **KEEP** | N/A |
| `react-native-reanimated` (already used) | UI-thread animations, scroll handlers | YES (already running) | Low | None (status quo) | None | Med | **KEEP** | N/A |
| `react-native-gesture-handler` (already used) | Gesture performance + correctness | YES (already running) | Low | None (status quo) | None | Low→Med | **KEEP** | N/A |
| `@welldone-software/why-did-you-render` | Find wasted renders in dev | **NOT SURE → treat as NO** (reported issues + React Compiler incompatibility) | Med | Low (dev-only) | Medium | Med (debug value) | **NO** (for now) | Use React DevTools Profiler + our `src/perf/*` probes; add targeted memoization instead of global WDYR |

### Notes / citations
- **FlashList**: Expo maintains official docs and installation guidance (see link above), and it ships in Expo SDK projects.
- **why-did-you-render**: npm docs and open issues indicate incompatibilities (notably with React Compiler); for Kairo we prefer stable built-in profiling + targeted probes.

---

## Non-library improvements worth considering

These are **not** new libraries; they’re config/code-level best practices. We will only apply them if baseline data suggests they’re warranted and they don’t risk behavior changes.

- **`react-native-screens`**: calling `enableScreens()` can improve navigation memory/perf in some setups (docs: [react-native-screens](https://docs.expo.dev/versions/latest/sdk/screens/)).  
  - Risk note: usually safe, but we’ll treat it as an optimization behind baseline proof, because it can subtly change lifecycle/mounting.

- **Avoid blanket “freeze inactive screens” toggles across all tabs**: React Navigation **`freezeOnBlur`** saves work for inactive routes but thawing **`FlashList`** can hitch. Kairo freezes **Calendar** and **Today**, but **`Journal`** opts into **`freezeOnBlur: false`** (`RootNavigator.jsx`) as a pragmatic trade-off.

