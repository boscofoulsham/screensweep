# Changelog

## 0.1.0 (unreleased)

First release.

- `screensweep run` sweeps every route in light and dark mode, on a small and a large phone, at default and large text size, in Chrome through Playwright, and runs the flows in `screensweep.config.json`.
- Exact checks pass or fail, have a severity and a suggested fix, and decide the exit code: `overflow`, `tap-target`, `contrast`, `console-error`, `flow` and `visual-diff`. The README defines each one as the code computes it.
- Everything that depends on what the app meant is a note, with screenshots, the element and the step, and with no severity, no fix and no effect on the exit code: `revert`, `flicker`, `clipped`, `unreachable`, `sticky`, `covered`, `sideways`, `background`, `loop`, `no-change`, `content` and `judge`.
- `AGENTS.md`, also printed by `screensweep guide`, tells a coding agent how to judge each kind of note, with worked examples.
- One rule for what a person can see, shared by `expect`, `tap` and the `unreachable` note. Inverted and reversed lists are scrolled by the browser.
- Flows: `goto`, `tap`, `type`, `wait`, `expect` (with `transient` and `watch`) and `reload`. A `tap` has one timeout for finding its target and tapping it.
- Expo Router routes are discovered from `app/` or `src/app/`.
- `report.md` and `report.json`; `screensweep baseline` (a dry run when a baseline exists, unless `--force`), `report`, `init` (with `--agent` for a Claude Code skill) and `demo`.
- Optional `--judge`, which asks Claude to look at screenshots and adds what it says as notes. Off by default; needs `ANTHROPIC_API_KEY`.
- Experimental `--driver ios` for the iOS Simulator, not verified on a real one.
