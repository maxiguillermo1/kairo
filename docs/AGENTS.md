# AGENTS.md — Kairo's constitution

What Kairo is, and what every change is held to. Read it before changing what a person sees. How to build and check is in [`CLAUDE.md`](../CLAUDE.md); where work stands is in [`engineering/PROGRESS.md`](./engineering/PROGRESS.md).

---

## Kairo identity

### The heart of the product (non‑negotiable)

Kairo is **not** primarily a productivity suite, a goals hub, a habit tracker, a reminders manager, or an AI assistant. Its **true core** is:

> **A beautiful emotional timeline of your life** — especially the **yearly color map of moods across time**.

That map is the **primary emotional artifact**: users should be able to **remember periods through color**, sense **seasons and phases**, and **revisit how stretches of life felt** — calm, private, and visually timeless. Everything else exists **only** to **support, enrich, contextualize, and deepen** that timeline — never to compete with it for attention or identity.

### Product hierarchy (evaluate every change against this)

When auditing habits, goals, reminders, insights, narrative, Daily Activity, Today, calendar, navigation, or extensions, ask: **“Does this strengthen the emotional timeline?”** If not, prefer to **simplify**, **reposition**, or **reduce prominence** rather than expanding scope.

1. **Mood timeline** — month and **year** views as the emotional memory surface (color as recall, not analytics).
2. **Reflection** — short notes and gentle prompts that attach meaning to days and seasons.
3. **Emotional continuity** — insights, narrative, and copy that connect time without judgment or gamification.
4. **Context systems** — habits, goals, reminders as **optional context** around *why a period might have felt the way it did* (never “maximize output”).
5. **Supporting insights** — sparse, trustworthy observations; never a dashboard of scores.

### What Kairo is

- A **calm, local-first emotional memory** anchored in **mood across time**, rendered as a **visual, year-scale color story** users can return to for years.
- **Apple-inspired**: minimal chrome, soft surfaces, native-feeling motion, premium restraint — tuned for **emotional calm**, not dashboard energy.
- **Mood- and memory-first** — journal, calendar, and Today **orbit** the timeline; throughput and “optimization” are non-goals.
- **Lightweight**: no account required for core use; data stays on the phone by default. Sign in and sync are optional and being built (`DECISIONS.md` § 30).
- **Emotionally intelligent in tone**: observational, humble language; supportive without toxic positivity or pseudo-therapy.

### What Kairo is not

- **Not** a corporate planner, OKR tracker, or productivity command center.
- **Not** a habit or goals product **first** — those are **supporting context** for mood reflection, not the hero surface.
- **Not** a dense analytics product: the year map is **emotional memory visualization**, not a scoreboard (avoid cluttered metrics, competitive framing, and engagement loops).
- **Not** “feature maximalism” at the expense of calm layout, scroll performance, or **visual clarity of the mood map**.

### Why it exists

Kairo exists so people can keep a **private, beautiful record of how life felt** — and optionally add **gentle** structure (habits strip, long-horizon goals, day reminders) that **contextualizes** the colored timeline **without hijacking** it.

## Emotional design & UX inspirations

Kairo borrows **feel** from products people already trust for calm structure — e.g. **Apple Calendar, Journal, Reminders, Health**, and gentle habit metaphors (**Strides**, **Things**, **Structured**) — **without** importing their density wholesale.

The **yearly mood color field** should feel closer to **browsing meaningful memories** than to scanning analytics: emotional density at a glance, not a dashboard.

### Guardrail: inspirations, not imitation overload

Adding a feature because it exists elsewhere is **not** enough. Every addition must pass:

- Does it **strengthen the emotional timeline** (clarity, beauty, memory, continuity of the mood map)?
- Does it **preserve calm** and **low visual noise**?
- Does it **respect hot paths** (calendar, journal, Today scroll)?
- Does it **default to private/local** and avoid surprise logging or tracking?

If any answer is “no,” **do not ship** without an explicit product decision and docs update.

---

---

## What every change is held to

1. **What a person sees.** Flows, layouts and motion change only when the task asks for it.
2. **Their days are safe.** A fix or a feature that touches the store comes with a test that fails without it. The store survives a kill, a full phone and a damaged file (`DECISIONS.md` §§ 27 and 29).
3. **Days are local days.** A calendar day is local `YYYY-MM-DD`.
4. **Private by default.** Nothing leaves the phone without a written privacy review of what is sent, when and why. Journal notes leave only by explicit opt-in. A day's photo never leaves (§ 24).
5. **Usable by everyone.** [`ACCESSIBILITY.md`](./ACCESSIBILITY.md) holds: VoiceOver, the largest text, Reduce Motion, Increase Contrast.
6. **Kairo's own look.** It takes no other app's shapes, type, screens, name or marks (§ 28).

The release bar is [`engineering/SHIP_BAR.md`](./engineering/SHIP_BAR.md). Every change names the gate it moves.
