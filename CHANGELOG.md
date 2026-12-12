# Changelog

## 0.1.0 (2026-12-03)

First release.

- `screensweep run`: sweeps every route × state (light/dark × small/large phone × default/large text) in Chrome via Playwright.
- Checks: overflow (clipped text, content past the screen edge), overlap, cutoff (under pinned headers/tab bars, above the screen), tap-target, contrast (WCAG AA), console-error, flicker, revert, dead-loop, flow expectations, visual-diff.
- Flows in `screensweep.config.json`: goto, tap, type, wait, expect, reload, with a burst of timeline capture after each step.
- Expo Router route discovery from `app/` or `src/app/`.
- `report.md` (grouped by screen and state, with crops and suggested fixes) and `report.json`.
- `screensweep baseline` (dry run unless `--force` when a baseline exists), `screensweep report`, `screensweep init` (with `--agent` for a Claude Code skill), `screensweep demo`.
- Optional `--judge` mode that asks Claude to review screenshots (off by default, needs `ANTHROPIC_API_KEY`).
- Experimental `--driver ios` for the iOS Simulator via `xcrun simctl` (not yet verified on a real Simulator).

Changes after the first independent review (still 0.1.0, unreleased):

- `overlap` measures the ink of each line of text instead of its line box, skips icon-font glyphs, emoji, labels on their own field, field adornments and controls that draw no box, and uses one rect per line for wrapped inline links.
- `overflow` no longer flags peeking carousel slides or scroll-snap carousels; letters shaved at the edge are `low`.
- `contrast` reads the background from the screenshot pixels behind the text; varied backgrounds, 1-2 character text and ratios between 3:1 and 4.5:1 are `low`; one issue per colour pair.
- Screens are checked only after `aria-busy` regions and skeletons are gone (and briefly waiting for indeterminate spinners), in every state, so results no longer depend on `--concurrency`.
- `expect` matches case-sensitive whole words by default (`match: "exact" | "substring"` to change it) and never matches the control the flow just tapped.
- A tap that navigates and is sent straight back is reported as a redirect loop naming the route, not as "did nothing".
- After an action, the old value coming back is reported as a `revert`; one flicker event is reported once; a tapped button's own label changing is not reported.
- Reports name the Expo Router source file of each route; uncaught errors carry their top stack frame; the browser's own missing-favicon request is ignored.
- `--url` accepts `user:pass@` for HTTP basic auth and never prints the password; `--serve` explains Expo `server` exports; `--judge` problems are printed to stderr and truncated replies are noted.

Changes after the second independent review (still 0.1.0, unreleased):

- Severity discipline: `high` only for near-certain breakage (clipped text, content past the screen edge, two overlapping controls, console errors, failed `expect`, reproduced reverts); heuristics are at most `medium`; `--fail-on` now defaults to `high`.
- Flicker, revert and dead-loop findings are replayed (the flow up to one step past the finding, or a second load of the screen); findings seen only once are `low`.
- The flicker timeline is split at URL changes (list → detail is not a flicker); text replaced in place is not "appeared then disappeared"; avatar fallback initials are ignored; strings that come and go together are one issue.
- Loading detection covers shadcn/ui `data-slot="skeleton"`, `animate-pulse`, `data-loading`, placeholder classes and block-character placeholders, with a 500 ms minimum wait in every state.
- Overlap: floating layers (menus, listboxes, dialogs, tooltips, popovers, elevated panels) are ignored; explicit thresholds (8 px both ways for two controls, 4 px across and 30% of the font size when text is involved) replace the area rule; overlap involving text is `medium`.
- Tap targets: WCAG 2.5.8 (24×24) is `medium`, Apple's 44×44 is `low`; inline links in any inline wrapper (footnotes) and browser-drawn controls are exceptions; React Native Web's `<Switch>` is judged at the native 51×31.
- `expect` handles apostrophes and quotes in the default `word` mode; unexpected errors are no longer swallowed as "not visible".
- A revert on the same URL is never also a dead loop; revert messages give the time since the action; redirect-loop fixes name every hop, first hop first; a too-tall bottom sheet gets a sheet fix; several children sticking out of one container are one issue.
- New `content` check: text that differs between light and dark mode.
- Suppression with `data-screensweep-ignore` (all checks or listed ones) in the page.
- `--routes ""` is a usage error; a config with a BOM is accepted; a 401 is reported as a credentials problem (exit 2); names are trimmed; "1 combination"; quitting `| head` no longer crashes.

Changes after the third independent review (still 0.1.0, unreleased):

- Flow taps skip matches inside `inert`, `aria-hidden="true"` or `hidden` subtrees and unrendered ones, and prefer a match that is on screen and on top at its centre, then a control over plain text; switching back to a tab in an Expo Router `Tabs` app by its title now works.
- An `expect` counts text that the tapped control gained because of the tap ("Follow" → "Following", "Pause" → "Resume", "✓ Correct" in the chosen answer); only text it already showed before the tap is left out, and an expect that fails for that reason alone is a `low` flow note, never a failure or a revert.
- A tap blocked by something on top of the target names that element (and whether it is invisible) and points the fix at it; no doubled full stops.
- `overlap` also finds a small opaque box (a price pill, a badge) painted over the letters of other text; skips empty value-less `role="slider"` backgrounds (`@gorhom/bottom-sheet`) and one- or two-character symbol glyphs used as icons.
- `tap-target` judges a range input that ignores taps (dual-thumb sliders) by its thumb.
- `contrast` below 1.5:1 is `high`; text over a varied background is grouped separately; a group is described by its most severe member.
- `cutoff` inside a positioned dialog or panel names the offset (top, transform, margin) that puts its top above the screen.
- Which screens reached by flows get the layout checks no longer depends on job timing: they are reported after all jobs finish, in config order, skipping screens already checked as routes.
- `httpCredentials` is validated; the README documents `driver` and `httpCredentials`.

Changes after the fourth independent review (still 0.1.0, unreleased):

- `overlap`: a control positioned over a scroll container it is not inside (the React Native floating action button over a `FlatList`) is judged like a pinned bar. The container is measured where it is and scrolled to its end, and only content that no scroll position brings clear of the control is reported, with the padding the list needs. A positioned control over content that cannot scroll clear of it is still reported.
- Occlusion is hit-tested for items above and below the first screenful too (scrolled into view and back), so swipe-to-reveal actions behind an opaque row are not overlaps anywhere on the page.
- A button under a visible banner gets a "move it, reserve space or let the user dismiss it" fix; the "pointerEvents: 'none'" wording is kept for invisible overlays.
- A failed `expect` after a tap that changed nothing in the page says so and points at the tap's handler.
- A negative top margin that pulls content under the header (or above the screen) is named in the fix.
- `low` tap targets that share one style are one issue with a count.
- Fixes name elements by their own testID, id or aria-label, or by role and text before an anonymous React Native Web selector; selectors are also anchored on a unique `aria-label`.
- Timing windows are exactly `burst.duration` long however slow the machine is; a value the screen already showed before an action coming back is not a revert; an `expect` or `wait` that does not follow an action on the same page cannot report a revert; a tap that opens a new document is judged as a page load.

Changes after the fifth independent review (still 0.1.0, unreleased):

- A `transient` expect sees text in `role="status"`, `role="alert"` and `aria-live` regions (accessible toasts) and looks back to the last action, not just the previous step.
- `overflow` measures horizontal clipping on the visible characters, so the space that hangs at a line break in `white-space: pre-wrap` text (React Native Web's `Text`) is not "cut off"; text pushed entirely out of a one-line row that hides its overflow is reported.
- `overlap` reports a control completely covered by something that does not move away from it (high).
- `cutoff` reports content below the bottom of a panel that runs off the screen and cannot scroll (high), and content lifted above the top of an inner scroll view, naming the transform or negative margin.
- A badge over text is one issue; text entirely off the screen is not flicker; text in the shadow of a floating button uses the CSS background colours.
- Fixture data uses invented places only.

Changes after the sixth independent review (still 0.1.0, unreleased):

- A panel running off the bottom of the screen is not reported when it is a sheet the user drags or expands (a pan surface, a sheet or drawer label such as `@gorhom/bottom-sheet`'s, sheet-library data attributes, a handle); one pushed down by a transform without those signs is `low`; fixes limit the height and scroll the content.
- A control completely covered by another element is reported however the cover is placed; only bars pinned to the top or bottom edge are left to `cutoff`, and points outside a rounded control are not tested.
- `expect` and `transient` count text only when it is on the screen (or, for `expect`, can be scrolled to); a toast parked off the screen fails, and the message says so.
- Content under a sticky header inside a scroll view at its top is reported, naming the negative margin.
- Flow screens are matched by text and by where that text is, so a moved layout with the same text is checked.
- A pull-to-refresh hint above a scroll view is not reported; a negative side margin, a fixed height and a dialog get their own fix wording.
- Fixture data uses invented merchants and brands.

Changes after the seventh independent review (still 0.1.0, unreleased):

- `expect` accepts text that any scroll view it is in can bring into view, horizontal ones included; a scroll view reaches only as far as its own box, so text in a closed sheet parked off the screen is not visible, whatever scrolls inside it, and neither is text off the screen of a page that cannot scroll there.
- A passing `expect` no longer holds the flow for `burst.duration`: it is watched in the background until the next action (or, at the end of a flow, for the rest of that time); a `watch` key on the step holds the flow for that long instead.
- The window after a tap or type is timed from the page's own input event, and timeline changes are timed by the DOM change, so short swaps are measured the same on a busy machine.
- A sticky bar at the bottom of a scroll view is not taken for a header; negative margins on a covering element or a sticky header are named in the fix.
- The carousel exemption for slides applies only to a single row of items, so a grid made too wide is reported.
- The page's body scroll position is restored after measuring (an app shell with `overflow: hidden` on html and body was left scrolled).

Changes after the eighth independent review (still 0.1.0, unreleased):

- A tap on something in a toast (an Undo) right after an `expect` happens at once: the screens in between are not checked for layout (a report note says so), and other jobs hold back their screen captures until the tap is done. Taps on a target that is on screen and still go straight there in one call; screen checks run after all jobs, so they no longer hold up the next browser call.
- An exact text match that can be scrolled to (a chip in a horizontal tab strip) beats a partial match on the screen.
- Content before the start of a scroll view that is at its start, and a sticky element moved outside its scroll view, are not visible to `expect`.
- A slider with several rows laid out column by column, or moved sideways, is a carousel; an optimistic update rolled back together with an error message is a `low` note, not a `revert`.
- `watch` must be a number of milliseconds (0-60000); a toast resting partly on the screen is worded as a toast; a collapsed bar without `aria-hidden` gets advice to hide it properly.
