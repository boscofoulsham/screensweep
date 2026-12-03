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
