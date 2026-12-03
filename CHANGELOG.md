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
