# screensweep

After an AI coding agent changes your app, screensweep opens every screen in light and dark mode, on a small and a large phone, at default and large text size, and runs your flows. What it can measure passes or fails. What needs a judgement becomes a note with screenshots, for the agent to judge.

## Why

I build an Expo app mostly with Claude Code, and after every change I was re-walking the whole app by hand: text clipped in dark mode, a badge sitting on top of a name, a screen that flashes the wrong state, a save that quietly reverts. The agent never sees any of that, because it never looks.

Some of those problems can be measured, and some cannot: a value that goes back after a tap is a bug in one app and a deliberate rollback in another. My first versions guessed, and the guesses were wrong too often. So screensweep now fails a run only on things it can measure, and hands the rest to the coding agent, which can read your code, with the evidence and a [guide](AGENTS.md) on how to judge it.

Other people are asking for the same thing: the "ProofShot: give AI coding agents eyes to verify the UI they build" Show HN ([161 points, 106 comments](https://news.ycombinator.com/item?id=47499672)) has commenters asking how it would work for mobile apps and the iOS Simulator, and Maestro's "[Feature Request] Visual Regression Testing" issue ([#1222](https://github.com/mobile-dev-inc/Maestro/issues/1222)) has a long comment thread (20 comments on the page when I checked in December 2026).

## Real output

This is `screensweep demo` run against the bundled demo app, which has planted bugs, some only in dark mode, on small phones or with large text (copied from a real run; nothing edited):

```text
$ screensweep demo
screensweep 0.1.0: checked 49 screen×state combinations (6 routes × 8 states, plus 3 flows) in 25.2s

  HIGH    28   console-error 8, overflow 16, flow 4
  MEDIUM  16   contrast 8, tap-target 8
  LOW      0

11 distinct issues (the same issue in several states counts once here):
  [high]   /  console-error: console.error: Failed to load avatar for user 42
  [high]   /profile  overflow: Text "Alexandra Montgomery-Smith" is cut off horizontally by 222px (its container hides the overf…
  [high]   /profile  overflow: Element sticks out 41px past the right edge of the 375px-wide screen ("128 Notes 14 Lists 6 Frien…
  [high]   /settings  overflow: Text "Notifications paused today" is cut off vertically by 15px (its container hides the overflo…
  [high]   flow:answer quiz  flow: flow "answer quiz" step 2 (expect testID "answer-tick" not visible) failed: expected testID "…
  [high]   flow:invite a friend  flow: flow "invite a friend" step 5 (expect "Invite sent to Sam" visible) failed: expected "Inv…
  [high]   flow:save display name  flow: flow "save display name" step 4 (expect "Sam Taylor" visible) failed: expected "Sam Tay…
  [high]   flow:save display name  flow: flow "save display name" step 6 (expect "Sam Taylor" visible) failed: expected "Sam Tay…
  [medium] /  contrast: Text "Last synced 2 min ago" has contrast 1.74:1 (#c4c4c4 on #ffffff); WCAG AA needs 4.5:1.
  [medium] /  tap-target: Tap target "Dismiss tip" is 20×20px; WCAG 2.5.8 needs at least 24×24.
  [medium] /settings  contrast: Text "Your name is shown to friends you invit…" has contrast 1.65:1 (#3a3a3a on #121212); WCAG A…

6 notes to look at (no severity; notes never change the exit code): revert 1, flicker 2, unreachable 1, covered 1, loop 1.
  [note]   flow:save display name  revert: After the action the screen showed "Sam Taylor" for 800 ms, then "Sam" (what it showe…
  [note]   /  flicker: "Your streak: 5 days" appeared for 300 ms and then disappeared while the screen loaded.
  [note]   /friends  flicker: "You + Sam" was replaced by "Invite Sam" for 350 ms, then came back while the screen loaded.
  [note]   /settings  unreachable: "Account" is rendered but not visible, and scrolling did not bring it into view: its box is a…
  [note]   /profile  covered: the span "PRO" (`#app > div:nth-of-type(1) > span`) is drawn over part of "Alexandra Montgomery-Sm…
  [note]   flow:invite a friend  loop: After flow "invite a friend" step 4 (tap "Send invite") the app showed the same screen as…
Judge each note with AGENTS.md ("screensweep guide" prints it).

Report: screensweep-demo/report.md  (JSON: screensweep-demo/report.json)
"screensweep run" would exit 1 here (28 new issues at high or above); the demo itself exits 0.

This was the demo app with planted bugs; "screensweep demo --fixed" sweeps the fixed version.
```

`screensweep demo --fixed` sweeps the same app with every bug fixed and reports no issues and no notes (the test suite checks both).

An excerpt of the `screensweep-demo/report.md` that run wrote, with an issue and a note:

```markdown
### /profile

#### All 8 states

- **[high] overflow**: Text "Alexandra Montgomery-Smith" is cut off horizontally by 222px (its container hides the overflow).
  - Where: `#app > div:nth-of-type(1) > div` · "Alexandra Montgomery-Smith"
  - Screenshot: shots/003-profile-light-small-default-text-overflow.png
  - Suggested fix: Let "Alexandra Montgomery-Smith" wrap or shrink inside `#app > div:nth-of-type(1) > div` (remove the fixed width or nowrap), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.

#### light/small/default-text, light/small/large-text, dark/small/default-text, dark/small/large-text

- **[high] overflow**: Element sticks out 41px past the right edge of the 375px-wide screen ("128 Notes 14 Lists 6 Friends"), so it is cut off or the page scrolls sideways.
  - Where: `#app > div:nth-of-type(2)` · "128 Notes 14 Lists 6 Friends"
  - Screenshot: shots/004-profile-light-small-default-text-overflow.png
  - Suggested fix: Make `#app > div:nth-of-type(2)` fit the screen width: drop fixed widths larger than 375px, use maxWidth: '100%' / flexShrink: 1, or let the row wrap.
...

## Notes
...

### revert

- **flow:save display name** (/settings), light/small/default-text: After the action the screen showed "Sam Taylor" for 800 ms, then "Sam" (what it showed before) came back.
  - Step: flow "save display name" step 3 (tap "Save")
  - Element: `[data-testid="saved-name"]` · "Sam Taylor → Sam"
  - On screen: 0 ms: "Sam"; 79 ms: "Sam Taylor"; 879 ms: "Sam"
  - Evidence: before: notes/057-settings-light-small-default-text-revert-before.png · during: notes/058-settings-light-small-default-text-revert-during.png · after: notes/059-settings-light-small-default-text-revert-after.png · screenshot: notes/060-settings-light-small-default-text-revert-screen.png
...
```

## Quickstart

You need Node 22 or newer and Google Chrome (or Chromium) installed. screensweep does not download a browser.

See it work on the bundled demo (no app needed):

```sh
npx screensweep demo
```

Then on your own app. For Expo, start the web dev server in one terminal and sweep it from another:

```sh
npx expo start --web
npx screensweep run --url http://localhost:8081
```

Run it from your project root: if there is an Expo Router `app/` or `src/app/` folder, the routes are found automatically. Then hand `.screensweep/report.md` to your agent, or let it do the whole loop: `npx screensweep init --agent` writes a Claude Code skill that runs the sweep after UI changes, fixes the issues and judges the notes with `npx screensweep guide`.

> **Try it before it's published.** screensweep is not on npm yet, so `npx screensweep` will not find it. From a clone of this repo:
>
> ```sh
> npm pack
> npm install -g ./screensweep-0.1.0.tgz
> screensweep demo
> ```

## Issues and notes

| | Issues | Notes |
| --- | --- | --- |
| What | Exact checks: measured, with the definitions below | Things seen that need a judgement about what the app meant |
| Ids | `overflow` `tap-target` `contrast` `console-error` `flow` `visual-diff` | `revert` `flicker` `clipped` `unreachable` `sticky` `covered` `sideways` `background` `loop` `no-change` `request` `content` `judge` |
| Severity and suggested fix | Yes | No |
| Exit code | Decide it | Never change it |
| Who acts | Fix them | The coding agent judges each one with [AGENTS.md](AGENTS.md): a bug, intended, or ask the person |

`screensweep guide` prints AGENTS.md. It covers each kind of note, with worked examples: a revert against an optimistic rollback with an error, flicker against loading, clipped text against a carousel or tab track, an inverted list, and a sticky bar.

## The exact checks

All sizes are CSS px. Positions are measured with the page scrolled to its top. Text, and controls for `tap-target`, that moved, changed size or changed opacity while the screenshot was being taken are left out.

### overflow

Text is measured line by line on its words (a space left hanging at the end of a line does not count). Its *own box* is the nearest block around it. Screen-reader-only text (`clip`, `clip-path: inset(50%)` or a 1 px box) and rotated or skewed text are left out.

| Case | Rule | Severity |
| --- | --- | --- |
| Cut off by its container | The nearest box that hides overflow on that axis (`hidden` or `clip`, not a scroll view) cuts a line by more than 1 px, with part of the text inside and part outside. Everything from the text's own box up to that container is in normal flow: no transform, no absolute, fixed or sticky position, and the container has not been scrolled by code. Sideways, the text must also be more than 1 px wider than its own box's content area. Up and down, the letters are measured, not the line box: 18% of the font size is taken off the top and 12% off the bottom (at most a quarter and a fifth of the line). Not counted: `-webkit-line-clamp` (React Native's `numberOfLines`), and sideways `text-overflow: ellipsis` on that container | high; low when less than half the font size is cut off up or down |
| Runs past its own box | A line runs more than 2 px past the side of its own box (inside the border), and nothing in the row above cuts it. Not counted when that box hides or scrolls its own overflow. In a view that only scrolls sideways (a code block), counted only when the text runs over something beside its box | medium |
| Past the edge of the screen | An element's box ends more than 1 px past the left or right edge of the screen, it and everything around it are in normal flow, and no element around it hides or scrolls overflow sideways (the page's own `html` and `body` do not count). Several children of one element are one issue | high |

So an inverted list (`transform: scaleY(-1)`), a carousel or tab track moved by a transform, a carousel moved by `scrollLeft`, and a card peeking out of a row are never `overflow` issues for being cut by the container they move in. Text cut by its container in any of those ways is a `clipped` note.

### tap-target

Links, buttons, form fields, elements with a control `role` and elements with a `tabindex` whose width or height is under 44 px (`tapTarget.min`; half a pixel of rounding is allowed).

- **Size:** the box on the screen, or the layout box before transforms when that is larger (a slide drawn at 90%). A checkbox or radio counts its label. React Native Web's `<Switch>`, drawn at 40×20, is judged at the 51×31 of the iOS system switch. A range input with `pointer-events: none` is judged by its thumb.
- **Severity:** medium under 24×24 (WCAG 2.5.8), low from there to 44. Controls the browser draws itself (unstyled checkbox, radio, range, date, file, colour, select) are at most low.
- **Left out:** disabled controls, links inside a line of text, visually hidden controls (a 1 px or clipped "Skip to content" link), controls entirely clipped away or off the side of the screen. WCAG's spacing exception is not applied.
- Low ones with the same element, classes, parent and size are one issue with a count.

### contrast

WCAG AA: 4.5:1, or 3:1 for text of at least 24 px, or 18.66 px bold.

- **Settled screens only.** A screen that had not settled within `settle.timeout` is not checked, and the report says so under Messages.
- **Colours** come from the styles: the text colour and every background and opacity around it, composited.
- **The screenshot must confirm the background,** or it is not an issue. It is read behind the words, leaving out words with an emoji or a symbol like © (they are drawn in their own colours) and lines with a bar or panel over a corner: the most common colour there, without the letters, must be at least 70% of what is there and within 16 (RGB distance) of the styles' colour.
- **Otherwise it is at most a `background` note:** when the screenshot shows something else there (a photo, a layer, a gradient), when the styles include a background image, gradient, filter, blend mode, text shadow or text outline, and when there are too few pixels to read. Text behind a picture or a gradient gets neither.
- **Severity:** high below 1.5:1, medium below 3:1, low above that and for text of one or two characters.
- **Left out:** disabled controls, icon glyphs and emoji on their own, screen-reader-only text, rotated text, text under 10% opacity, and text with something drawn over the middle of its first line.
- One issue per colour pair and screen.

### console-error

The app called `console.error`, or an error was not caught, while the screen or flow step was showing; or a route in the sweep failed to load or returned HTTP 400 or above. High.

Lines the browser writes to the console by itself, such as `Failed to load resource: the server responded with a status of 401`, are not the app's and never fail a run. The failed request is a `request` note.

### flow

A flow step that failed: see [Flows](#flows). High.

### visual-diff

Only with a baseline. More than `visualDiff.maxDiffRatio` of the pixels differ from the accepted screenshot (pixelmatch, `visualDiff.threshold`), or its size changed. Medium.

## Notes

Each note says what was observed, on which screen and state, at which step (the flow step, or `open /route`), and the element where there is one (`loop`, `request`, `content` and `judge` are not about one element). Evidence:

- **`revert` and `flicker`** have crops with a red box around the element: `before` (the screen before the action; not on a page load), `after` (the end of the window), and `during` when a screenshot was taken while the text was showing. They also have the whole `screenshot` at the end, and the sequence of what was on the screen, in ms from the action.
- **Layout notes** have a `crop` with a red box and the whole `screenshot`; found during a flow, also `before`, the screen before that step. When the element is off the screen there is no crop but a `marker`: the screen with a red arrow at the edge, pointing to where it is.
- **`no-change`, `loop` and, in a flow, `request`** have `before` and `after`. `content` has the dark `screenshot` and the `light` one.

| Note | What was seen |
| --- | --- |
| `revert` | After a tap or typing, the screen showed new text for at least `flicker.revertAfterMs`, and then the text it showed before came back. Or: an `expect` passed, and up to `burst.duration` later, before the next action, it no longer held |
| `flicker` | Text was replaced by other text and came back (after an action only if it took at most `flicker.maxFlashMs`; on a page load any duration), or text appeared and was gone within `flicker.maxFlashMs`. That includes an empty state ("No messages yet") shown for at least 100 ms before the data replaces it |
| `clipped` | Text hidden, entirely or in part, by a container that hides its overflow, in a way `overflow` does not count: the note names the transform, position or scroll offset between them |
| `unreachable` | Text or a control that is rendered but not [visible](#what-visible-means), and not inside `inert`, `hidden` or `aria-hidden="true"`, visually hidden, or behind an open dialog or large layer. When a live region (a toast, a banner) is what covers it, the note names it. Left out when one scroll brings it back: the page and its scroll views are scrolled by 60% of the screen, down and then up, and anything that moves by itself within a few frames (a header that hides on the way down) is not noted. At most 250 items per screen are tried; the report says when there were more |
| `sticky` | A `position: sticky` element with text entirely outside its scroll view, past the edge it sticks to |
| `covered` | Something painted over part of a text's letters. What scrolling would move apart (a pinned bar, a player or button outside the text's scroll view), live regions and layers over half the screen are not counted |
| `sideways` | The page scrolls sideways because of something placed by a transform or a position |
| `background` | Contrast that cannot be measured exactly and falls short of WCAG AA against at least one colour in the screenshot. No ratio is given when the pixels could not be read or a filter or blend mode changes the text's own colour |
| `loop` | In a flow, after a tap or a failed step, the same path and text as earlier in the flow, with another path in between |
| `no-change` | A tap after which no text, element, attribute or scroll position changed, with no navigation. Not reported for form controls, or when the tap opened a browser dialog or gave a `console-error` |
| `request` | A request that was answered with HTTP 400 or above, or not at all: its method, URL (without the query string) and answer. Cancelled requests and `/favicon.ico` are left out |
| `content` | Text that differs between light and dark mode in the same way at every phone and text size. Text about the theme itself is left out |
| `judge` | Only with `--judge`: something a Claude model thought looked wrong |

**The timing notes** come from a record of the visible text, taken on every DOM change. The window runs from the action to the next action (or the end of the flow), and at least `burst.duration`. It is split where the URL changes. Not looked at: text that is off the screen, text in `role="status"`, `role="alert"`, `role="progressbar"`, `aria-live` and `aria-busy` regions, text matching `flicker.ignoreText`, the tapped control's own label changing and changing back, avatar initials, a value the same screen had already shown before the action, and going blank and coming back. For "appeared and was gone", digits are ignored (clocks, counters), and so is text replaced in place by new text, unless it reads like an empty state: it starts with "No", "Nothing", "None", "Empty", "You have no" or "There are no", or says something "is empty" (English only).

## Flows

Flows go in `screensweep.config.json` (see [Configuration](#configuration)). A flow is a named list of steps; the first must be a `goto`. Each runs in its own browser context, in the first state unless `flowStates` says otherwise.

| Step | Meaning |
| --- | --- |
| `{"goto": "/route"}` | Open a route |
| `{"tap": "Save"}` | Tap the element with that text |
| `{"tap": {"testID": "send"}}` | Other targets, for `tap`, `type` and `expect`: `{"role": "button", "name": "Send"}`, `{"label": "…"}`, `{"placeholder": "…"}`, `{"selector": "css"}`. React Native's `testID` is `data-testid` on the web. A name, label or placeholder matches whole, or else as whole words in a longer one |
| `{"tap": "Next", "navigates": true}` | Fails if the path, the document and the screen's text are all still the same `stepTimeout` after the tap |
| `{"type": {"target": "Display name", "text": "Sam"}}` | Fill a field found by label, placeholder or testID |
| `{"wait": 500}` | Wait in ms |
| `{"expect": "Saved"}` | The text must become [visible](#what-visible-means) within `expectTimeout`, looked at every 100 ms. `"visible": false`: it must become not visible |
| `{"expect": {"text": "Saved", "match": "exact"}}` | How text matches: `word` (default: case-sensitive whole words, so "Vegetarian" matches "Diet: Vegetarian" but not "Vegetarians"), `exact` (the element's whole text) or `substring` (any case) |
| `{"expect": "Copied!", "transient": true}` | Also passes if the text was on the screen, or in a browser dialog, at any time since the last action and went again |
| `{"expect": "Saved", "watch": 1500}` | Once it passes, the flow waits that many ms and checks once more; if it no longer holds, the step fails |
| `{"reload": true}` | Reload the page |

After every `goto`, `reload`, `tap` and `type`, screensweep waits for the screen to settle, and until at least `burst.duration` ms have passed since the action. Each new screen a flow reaches then gets the exact checks and the layout notes. A failed `goto`, `reload`, `tap` or `type` ends the flow; a failed `expect` does not.

Text inside the control that was just tapped does not satisfy an `expect` if that control already showed it before the tap.

### What visible means

`expect` asks whether a person can see it, not whether it would take a tap. The same rule decides which element a `tap` looks for, and the `unreachable` note. An element is visible when it is rendered (not `display: none`, `visibility: hidden` or `opacity: 0`, and at least 1×1 px) and shows on the screen, now or after scrolling the way a person can:

- **Shows:** at one or more of seven points of its box (cut down by the containers that hide or scroll their overflow), nothing that hides it is painted over it. The points are 10, 30, 50, 70 and 90% across the middle, and 20 and 80% down the centre. `pointer-events` makes no difference.
- **What hides it:** a background colour at 90% opacity or more, counting the opacity of everything around it. Under 60%, or other text, does not.
- **What cannot be told:** under an image, a gradient, a canvas or a colour at 60 to 90%, which may be see-through. An `expect` never fails on that, whichever way it asks.
- **Scrolling:** the browser scrolls it into view; anything a person cannot scroll (`overflow: hidden`) is put back. If that does not show it, each scroll view and the page are tried at their start and end, and for a sticky element, the element next to it. Then everything is put back where it was.

The browser does the scrolling, so a list drawn upside down (`FlatList inverted`, `scaleY(-1)`) or laid out in reverse works like any other.

### Browser dialogs

`alert`, `confirm` and `prompt` are always answered OK, at once, and a `prompt` gets its default text. The report's Messages and the terminal say which dialog opened, at which step, and what was answered, and a step that then fails names it. To check a dialog's text, use `transient`: `{"expect": "Delete this list?", "transient": true}`. The Cancel path cannot be tested.

### Taps and toasts

A `tap` has one timeout, `stepTimeout` (3000 ms). Within it, screensweep looks for the target every 100 ms, then taps it once it is visible (a form field may be see-through, as apps draw their own box under it), enabled, has stopped moving and nothing is on top of it at its centre. If a re-render replaces the element before the tap is sent, it is looked for again.

Among the matches, an exact text or name wins over a partial match, one on the screen over one that needs scrolling, one that takes taps over one with `pointer-events: none`, a control over plain text, then the first in the document. Matches inside `inert`, `hidden` or `aria-hidden="true"` are never tapped.

A tap that fails says one of:

- `could not find "Undo" to tap within 3000 ms`, and whether it was in the page but not visible, or only in hidden content;
- `"Undo" was found, but the tap did not land within 3000 ms:` followed by `it went away before the tap landed`, `it stopped being visible before the tap landed`, `it moved off the screen before the tap landed`, `it was closed (inert) before the tap landed`, `it kept moving`, `it is disabled`, `<div class="veil"> was on top of it and would have taken the tap`, or Playwright's own message.

**Toasts.** Nothing is sped up for a toast. A tap on its Undo comes after the previous step's `burst.duration` (1.5 s) and the look at the new screen, so **a toast shown for less time than `stepTimeout` can be gone before the tap on a busy machine**, and on a very busy one a longer toast can be too. Lower `burst.duration`, or make the toast stay longer in your test build, if that happens.

## Usage

```text
screensweep demo       Serve the bundled demo app (planted bugs) and sweep it
screensweep run        Sweep your app and write .screensweep/report.md and report.json
screensweep guide      Print AGENTS.md: how a coding agent should judge the notes
screensweep baseline   Accept the last run's screenshots and issues as the baseline
screensweep report     Print the last report again
screensweep init       Write screensweep.config.json (and, with --agent, a Claude Code skill)
```

Every command takes `--help`; `screensweep --version` prints the version.

`screensweep run` options:

| Option | What it does |
| --- | --- |
| `--url <url>` | Base URL of the running app (default: config `url`, or `http://localhost:8081`). `http://user:pass@host` sends HTTP basic auth; the password is never printed or written to the report |
| `--serve <dir>` | Serve a static build instead, e.g. Expo's `dist/` from `npx expo export --platform web` with `web.output` set to `single` or `static` (a `server` export needs a server; use `--url` with the dev server) |
| `--port <n>` | Port for `--serve` (default: any free port) |
| `--routes <list>` | Comma-separated routes, e.g. `/,/settings` |
| `--states <list>` | Limit the matrix, e.g. `dark`, `light,small`, `large-text` or a full id `dark/small/large-text` |
| `--driver web\|ios` | `web` (default) or `ios` (experimental, macOS only) |
| `--fail-on <level>` | `high` (default), `medium`, `low` or `none` |
| `--judge` | Also ask Claude to review the screenshots (needs `ANTHROPIC_API_KEY`; off by default) |
| `--config <file>` | Config file (default `./screensweep.config.json`) |
| `--out <dir>` | Output folder (default `.screensweep`) |
| `--chrome <path>` | Chrome or Chromium binary (default: auto-detect, or `SCREENSWEEP_CHROME`) |
| `--concurrency <n>` | How many states, and how many flows alongside them, run in parallel (default 2). Keep it at or below the number of CPUs |
| `--json` | Print `report.json` to stdout instead of the summary |
| `-q, --quiet` | No progress lines |

`screensweep baseline` copies the last run's screenshots to `.screensweep/baseline/` and records its issues as known, so later runs show visual changes against those screenshots and only fail on new issues. If a baseline already exists it does a dry run and tells you what it would replace; add `--force` to replace it. `--rerun` sweeps first.

`screensweep init` writes `screensweep.config.json`. It never overwrites an existing file unless you pass `--force`, and `--dry-run` prints what it would write. `--agent` also writes `.claude/skills/screensweep/SKILL.md` (a [Claude Code project skill](https://code.claude.com/docs/en/skills)).

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | No new issues at or above `--fail-on` (`screensweep demo` also exits 0 when it ran) |
| 1 | New issues at or above `--fail-on` |
| 2 | Usage, config or environment problem: bad flag or config, URL not reachable, no Chrome, no report yet |

Notes are never counted. The default is `--fail-on high`; use `medium` or `low` to be stricter, `none` to never fail.

The summary goes to stdout; progress lines go to stderr, and only when it is a terminal. Colour is used only on a terminal, and never when `NO_COLOR` is set.

## Configuration

`screensweep.config.json` in the project root. Every key is optional; unknown keys are rejected so typos do not pass silently.

```json
{
  "url": "http://localhost:8081",
  "routes": ["/", "/settings"],
  "appDir": "app",
  "params": { "id": "42", "/user/[id]": { "id": "7" } },
  "states": ["light", "dark"],
  "flows": [
    {
      "name": "save display name",
      "steps": [
        { "goto": "/settings" },
        { "type": { "target": "Display name", "text": "Sam Taylor" } },
        { "tap": "Save" },
        { "expect": "Sam Taylor" },
        { "reload": true },
        { "expect": "Sam Taylor" }
      ]
    }
  ],
  "ignore": [{ "check": "tap-target", "route": "/legal/*" }],
  "failOn": "medium"
}
```

| Key | Default | Notes |
| --- | --- | --- |
| `url` | `http://localhost:8081` | Expo's web dev server default |
| `driver` | `"web"` | Same as `--driver`: `web` or `ios` (experimental) |
| `httpCredentials` | `null` | `{"username": "…", "password": "…"}` for HTTP basic auth. Credentials in the URL (`http://user:pass@host`) take precedence; either way the password is never printed or written to the report. Keep it out of a committed config file |
| `routes` | `[]` | Explicit routes. When empty, routes come from `appDir` (or `app/` / `src/app/` if found), else `/` |
| `appDir` | auto | Expo Router folder to discover routes from |
| `params` | `{}` | Sample values for dynamic routes, by param name or by pattern. Dynamic routes without one are skipped and listed in the report |
| `states` | all 8 | Same tokens as `--states` |
| `viewports` | `small` 375×667, `large` 430×932 | Add your own, e.g. `"tablet": {"width": 768, "height": 1024}` (it becomes a `--states` token) |
| `largeTextScale` | `1.35` | See "What large text means on the web" |
| `deviceScaleFactor` | `1` | Screenshot pixel density; layout checks work in CSS px either way |
| `checks` | all on | Switch an issue or note id off, e.g. `{"contrast": false}`. The ids are under [Issues and notes](#issues-and-notes) |
| `ignore` | `[]` | Drop issues and notes matching all given fields: `check` (an issue or note id), `route` (`*` glob), `state` (glob), `selector`, `text` (substring) |
| `flows` | `[]` | See [Flows](#flows) |
| `flowStates` | `"first"` | Flows run in the first state only; `"all"` or a list of state ids to run more |
| `burst` | `{"interval": 150, "duration": 1500, "onLoad": "first"}` | How long to stay on a screen after each action, in ms, recording its text (on every DOM change, and every `interval` ms). `onLoad` does the same for route loads in the `first` state, `all` states or `none` |
| `settle` | `{"quiet": 400, "minWait": 500, "timeout": 8000, "spinnerTimeout": 1500, "loadTimeout": 60000}` | A screen is checked once at least `minWait` ms have passed since navigation, the DOM and network have been quiet for `quiet` ms while the page was free to draw frames (a frame gap over 200 ms, such as a big bundle still executing on a busy machine, does not count as quiet), something has rendered (a page with no text, image or canvas yet is still loading) and no loading marker is showing, up to `timeout` ms. Loading markers: `aria-busy="true"`, `data-slot="skeleton"` (shadcn/ui), `data-skeleton`, `data-loading="true"`, Tailwind's `animate-pulse`, Bootstrap's `placeholder-glow`/`placeholder-wave`, any class containing `skeleton` or `shimmer`, a class token `placeholder` (or `placeholder-…`), and `aria-hidden` blocks drawn with block characters or non-breaking spaces; an indeterminate `role="progressbar"` is waited for at most `spinnerTimeout` ms, because some spinners never stop. A screen still loading at the cap is checked without `contrast`, and the report says so under Messages |
| `flicker` | `{"ignoreText": ["^(Loading\|Saving\|…)\\b"], "maxFlashMs": 1000, "revertAfterMs": 500}` | Used by the `flicker` and `revert` notes; see [Notes](#notes) |
| `expectTimeout` / `stepTimeout` | `2000` / `3000` | ms an `expect` has to hold / a `tap` or `type` has to find its target and act on it |
| `visualDiff` | `{"threshold": 0.1, "maxDiffRatio": 0.002}` | pixelmatch colour threshold, and the share of pixels that may differ |
| `tapTarget` | `{"min": 44}` | Minimum tap size in CSS px |
| `failOn` | `"high"` | Same as `--fail-on` |
| `concurrency` | `2` | Same as `--concurrency` |
| `judge` | `{"model": "claude-sonnet-5-5", "maxScreens": 8, "maxTokens": 1024}` | Only used with `--judge` |
| `ios` | see the iOS section | Only used with `--driver ios` |
| `outDir` / `chromePath` | `.screensweep` / auto | Same as `--out` / `--chrome` |

### Suppressing something

- In the config, by id plus route, state, selector or text: `"ignore": [{"check": "covered", "route": "/map", "selector": ".attribution"}]`. `check` takes an issue or note id. All given fields must match.
- In the page: `data-screensweep-ignore` on an element hides it and everything inside it from all layout checks and notes, and from flicker and loading detection; `data-screensweep-ignore="contrast tap-target"` only from those ids. In React Native: `dataSet={{ screensweepIgnore: '' }}`.

### What "large text" means on the web

iOS Dynamic Type and Android font scaling do not exist in a browser, so screensweep approximates them. In the large-text states it:

1. raises Chrome's default font size by `largeTextScale` (16px becomes 22px at 1.35, via the DevTools protocol's `Page.setFontSizes`), which scales `rem`, `em`, `%` and keyword font sizes; and
2. multiplies every `px` or `pt` `font-size` and `line-height` declaration by the same factor, in stylesheets (including rules React Native Web inserts at runtime) and in inline styles.

The viewport and device pixel ratio stay the same. 1.35 is roughly iOS's largest standard text size (xxxL) compared with the default (L); the accessibility sizes go much higher, so set `largeTextScale` to 2 or more if you support them. Sizes written with `calc()`, `clamp()` or viewport units are not scaled.

## Report format

`report.md` lists the issues by screen, then by the states they appear in, most severe first; then the notes by kind. Paths in it are relative to the file.

`report.json` (`reportVersion` 2):

```text
{
  tool: "screensweep", reportVersion: 2, version, generatedAt, driver, url,
  routes: string[], skippedRoutes: [{pattern, file, reason}], states: string[],
  flows: string[], flowStates: string[], failOn, durationMs,
  summary: { screensChecked, total, new, known, bySeverity: {high, medium, low},
             newBySeverity: {...}, failing, exitCode, notes, notesByKind: {...} },
  screens: [{ screen, path, state, screenshot, visibleText?, sourceFile? }],
  issues: [{ id, fingerprint, check, severity, screen, path, state, message, fix,
             selector|null, text|null, key, isNew, crop?, diff?, baseline?, sourceFile? }],
  notes: [{ id, fingerprint, kind, observed, screen, path, state, step|null,
            selector?, text|null, key, sequence?: [{ms, showing: string[]}],
            evidence: {before?, during?, after?, crop?, marker?, screenshot?, light?}, sourceFile? }],
  messages: string[]
}
```

- `summary.notes` counts a note once per screen, however many states it was seen in; `notes` has one entry per state.
- `messages` are about the run itself: a screen that did not settle, a browser dialog that was answered. The terminal prints the first five.
- `screen` is the route, or `flow:<name>` / `flow:<name> step N`. `sourceFile` is the Expo Router file a route came from.
- `visibleText` is the text on the screen when it was checked. If you sweep a signed-in account it can contain personal data: treat `report.json` like a screenshot.
- `fingerprint` is a hash of the id, path, state and `key`; `baseline` stores the issues' fingerprints as known. File paths are absolute.
- Selectors are anchored on the nearest `data-testid`, unique `id` or unique `aria-label` within five levels.

## The iOS driver (experimental)

`--driver ios` runs on macOS with Xcode. It opens each route as an Expo Router deep link with `xcrun simctl openurl`, sets `simctl ui <device> appearance light|dark` and `simctl ui <device> content_size large|extra-extra-extra-large`, freezes the status bar clock at 9:41, takes `ios.captures` screenshots `ios.captureInterval` ms apart with `simctl io <device> screenshot`, and restores the appearance and text size afterwards. Only two image-based results exist there: `visual-diff` against the baseline (an exact check) and `flicker` (a note: the screen changed and changed back while idle). Flows are not run, because simctl cannot tap.

```json
{
  "ios": {
    "urlPrefix": "myapp://",
    "devices": { "small": "iPhone SE (3rd generation)", "large": "iPhone 16 Pro Max" },
    "contentSize": { "default": "large", "large": "extra-extra-extra-large" },
    "captures": 5,
    "captureInterval": 300,
    "settleMs": 2000
  }
}
```

Use `myapp://` (your app.json `scheme`) for a development build, or `exp://127.0.0.1:8081/--/` for Expo Go. `screensweep init` fills `urlPrefix` from app.json when it can.

## How it works

1. Routes come from `--routes`, the config, or the Expo Router file tree (`(group)` folders, and `[param]` and `[...rest]` segments with sample values).
2. For each state, Chrome is opened through Playwright (`playwright-core`, using your installed Chrome) with that viewport, `prefers-color-scheme` and touch. One init script records the visible text on every DOM change; another, in large-text states, scales font sizes.
3. Each route is loaded and left to settle. In the first state it is also watched for `burst.duration`, for flicker on load.
4. Positions, styles, clipping and hit-tests are read in the page, a full-page screenshot is taken, and what moved meanwhile is left out. The checks run on that data in Node.
5. Flows run in their own contexts.
6. Results are deduplicated, compared with the baseline and written to the report.

No telemetry. The only network calls are to your app, and to the Anthropic API when you pass `--judge`.

## Limits

- **The web driver checks the web build of your app.** For Expo that is React Native Web: close to the native layout but not identical (fonts, safe areas, native-only components). It is a fast proxy, not a replacement for looking at the phone.
- **An exact check can still fail something you meant.** It is exact about the geometry, not about intent. The main cases: a "Read more" preview cut at a fixed height in normal flow (`overflow`, high; use `-webkit-line-clamp`, or an `ignore` rule), and small controls you accept (`tap-target`).
- **Exact checks miss what they do not define.** Text cut by a container that is moved by a transform, position or scroll offset is only a `clipped` note, even when it is a real bug (a grid too wide for its tab page). Clipped or covered images and icons are not seen at all. An `expect` passes on text under an image or a gradient, even an opaque one.
- **Notes are only as good as the judging.** Every carousel and tab view with hidden text gives a `clipped` note, and every rollback a `revert` note, also when they are right. Nothing in a note blocks a build. If your CI must fail on a value that reverts, write an `expect` with `watch`.
- **A change after the next action is not attributed.** A value that reverts after the flow has moved on is only noted if it happens before the next action. Use `watch`, or a `wait`.
- **Timing varies with the machine.** `revert`, `flicker` and which flow screens count as new can differ from run to run, and `expect` and `tap` can time out on a very busy machine. See [Taps and toasts](#taps-and-toasts) for short toasts. A `during` screenshot of a short flicker can be missing.
- **Loading detection is a heuristic.** A loading state with no marker that stays still for longer than `settle.quiet` is checked as if it were the final screen. A permanent element that looks like a loading marker makes every visit wait for `settle.timeout`; mark it with `data-screensweep-ignore`.
- **An empty state that flashes is recognised by its English words.** Any other text that is replaced in place on load is taken for a placeholder and not noted.
- **Scrolling is real.** To decide what is visible, scroll views are scrolled and put back at once; when something is off the screen, also for a few frames. An app that reacts to scroll events may see that. Rows a virtualised list has not rendered are not seen.
- **Where a tap lands** when two visible controls have the same text: the first in the document. Use a `role` and `name`, or a `testID`.
- **Large pages are capped** at 2000 text elements, 1500 controls and, for elements past the screen edge, the first 6000 elements.
- **Large text is an approximation** of Dynamic Type (see above). `allowFontScaling={false}` and `maxFontSizeMultiplier` are not reproduced on the web.
- **Visual diff needs a stable environment.** Fonts and Chrome versions differ between machines, so make the baseline where you compare.
- **`--judge` sends screenshots to the Anthropic API and costs money.** It was tested with a mocked API, not against the live one.
- **The iOS driver is not verified on a real Simulator.** It is built from documented `simctl` commands and tested against a fake exec that asserts the command lines. Spinners change between captures, so its `flicker` notes can be about them.
- **What this version was measured on.** The seven correct apps and two apps with 27 planted bugs of two independent reviews, built like React Native Web output or as plain pages (those of the first are in `test/fixtures/review9/`). At the default concurrency on a 2-CPU machine the correct apps got no high or medium issue and 23 notes, about carousels, tab pages, rollbacks, refused requests, closed sheets and rows under a toast. Of the 27 bugs, 12 were issues and 13 or 14 were notes; one was never reported (a counter row that turns out to wrap, so nothing is cut off), and a value that reverts 1.7 s after a tap was noted in about half of the runs, because the flow moves on at that moment. Three more correct apps were then written with patterns none of those had: two got no false failure at the first sweep, and in one three flow steps failed wrongly, for two reasons that are now fixed. So expect some on an app that does something nobody has tried. An earlier version at `--concurrency 4` with the machine busy failed taps in every correct app, mostly the Undo of a 4 to 5 s toast that had gone: keep `--concurrency` at or below the number of CPUs. Earlier versions were also swept against real Expo Router, MUI and Tailwind builds; this version has not been.

## Contributing

```sh
npm install
npm run lint
npm test              # unit tests, fixture pages in real Chrome and end-to-end CLI runs (several minutes)
npm run coverage      # the same with coverage
```

Tests need Chrome or Chromium (set `SCREENSWEEP_CHROME` if it is not in a standard place). `test/fixtures/exact/` has pages for the exact checks and layout notes, `test/fixtures/flows/` for flows and timing notes, and `test/fixtures/review9/` an independent reviewer's four correct apps and one with planted bugs. The real Expo test is opt-in: run `npx expo export --platform web` in an Expo Router project, then `SCREENSWEEP_EXPO_APP=/path/to/project npm test`.

False positives of the exact checks, and notes the guide does not help with, are the most useful reports: please include the `report.json` entry and, if you can, a small HTML page that reproduces it.

## License

MIT, see [LICENSE](LICENSE).
