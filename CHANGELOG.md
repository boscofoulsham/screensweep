# Changelog

## 0.1.0 (2026-12-26)

First release.

- `screensweep run` opens every route in light and dark mode, on a small and a large phone, at default and large text size, and runs the flows in `screensweep.config.json`.
- Exact checks pass or fail and decide the exit code: `overflow`, `tap-target`, `contrast`, `console-error`, `flow`, `visual-diff`.
- A flow step does exactly what Playwright does (`click`, `fill`, visible and hidden), on a target that matches whole; more than one match is reported as a flow to fix.
- Everything that needs a judgement is a note with evidence, which never fails a run; `AGENTS.md` (`screensweep guide`) tells a coding agent how to judge each kind.
- `baseline`, `report`, `init` (with `--agent` for a Claude Code skill) and `demo`.
- Optional `--judge` (Claude looks at the screenshots) and an experimental iOS Simulator driver, not verified on a real one.
