# screensweep

After an AI coding agent changes your app, screensweep checks every screen in light and dark mode, on a small and a large phone, at default and large text size, catches the UI breaks a person would catch, and writes a fix list the agent can act on.

## Why

I build an Expo app mostly with Claude Code, and after every change I was re-walking the whole app by hand: text clipped in dark mode, a badge sitting on top of a name, a screen that flashes the wrong state for half a second, a save that quietly reverts, an invite flow that loops back to where it started. The agent never sees any of that, because it never looks. screensweep looks for it on every screen and state, then hands the agent a `report.md` it can work through.

Other people are asking for the same thing: the "ProofShot: give AI coding agents eyes to verify the UI they build" Show HN ([161 points, 106 comments](https://news.ycombinator.com/item?id=47499672)) has commenters asking how it would work for mobile apps and the iOS Simulator, and Maestro's "[Feature Request] Visual Regression Testing" issue ([#1222](https://github.com/mobile-dev-inc/Maestro/issues/1222)) has a long comment thread (20 comments on the page when I checked in December 2026).

## Real output

This is `screensweep demo` run against the bundled demo app, which has planted bugs for every check, some only in dark mode, on small phones or with large text (copied from a real run; nothing edited):

```text
$ screensweep demo
screensweep 0.1.0: checked 49 screen×state combinations (6 routes × 8 states, plus 3 flows) in 31.5s

  HIGH    27   console-error 8, overflow 16, flow 1, dead-loop 1, revert 1
  MEDIUM  34   contrast 8, flicker 2, tap-target 8, overlap 8, cutoff 8
  LOW      0

14 distinct issues (the same issue in several states counts once here):
  [high]   /  console-error: console.error: Failed to load avatar for user 42
  [high]   /profile  overflow: Text "Alexandra Montgomery-Smith" is cut off horizontally by 222px (its container hides the overf…
  [high]   /profile  overflow: Element sticks out 41px past the right edge of the 375px-wide screen ("128 Notes 14 Lists 6 Frien…
  [high]   /settings  overflow: Text "Notifications paused today" is cut off vertically by 17px (its container hides the overflo…
  [high]   flow:answer quiz  flow: flow "answer quiz" step 2 (expect testID "answer-tick" not visible) failed: expected testID "…
  [high]   flow:invite a friend  dead-loop: Flow loops: after flow "invite a friend" step 4 (tap "Send invite") the app is back …
  [high]   flow:save display name  revert: "Sam Taylor" appeared after flow "save display name" step 3 (tap "Save") but was gone…
  [medium] /  contrast: Text "Last synced 2 min ago" has contrast 1.74:1 (#c4c4c4 on #ffffff); WCAG AA needs 4.5:1.
  [medium] /  flicker: "Your streak: 5 days" appeared for 583 ms and then disappeared.
  [medium] /  tap-target: Tap target "Dismiss tip" is 20×20px; WCAG 2.5.8 needs at least 24×24.
  [medium] /friends  flicker: Screen flickers: "You + Sam" was replaced by "Invite Sam" for 348 ms, then came back.
  [medium] /profile  overlap: "Alexandra Montgomery-Smith" and "PRO" overlap (31×11px).
  [medium] /settings  contrast: Text "Your name is shown to friends you invit…" has contrast 1.65:1 (#3a3a3a on #121212); WCAG A…
  [medium] /settings  cutoff: "Sam" is hidden under the header pinned to the top `#app > div:nth-of-type(1)`.

Report: screensweep-demo/report.md  (JSON: screensweep-demo/report.json)
"screensweep run" would exit 1 here (27 new issues at high or above); the demo itself exits 0.

This was the demo app with planted bugs; "screensweep demo --fixed" sweeps the fixed version.
```

`screensweep demo --fixed` sweeps the same app with every bug fixed and reports nothing (the test suite checks both).

An excerpt of the `screensweep-demo/report.md` that run wrote:

```markdown
## /profile

### All 8 states

- **[high] overflow**: Text "Alexandra Montgomery-Smith" is cut off horizontally by 222px (its container hides the overflow).
  - Where: `#app > div:nth-of-type(1) > div` · "Alexandra Montgomery-Smith"
  - Screenshot: shots/003-profile-light-small-default-text-overflow.png
  - Suggested fix: Let "Alexandra Montgomery-Smith" wrap or shrink inside `#app > div:nth-of-type(1) > div` (remove the fixed width or nowrap), or truncate on purpose with numberOfLines={1} / text-overflow: ellipsis.
- **[medium] overlap**: "Alexandra Montgomery-Smith" and "PRO" overlap (31×11px).
  - Where: `#app > div:nth-of-type(1) > div` · "Alexandra Montgomery-Smith / PRO"
  - Screenshot: shots/005-profile-light-small-default-text-overlap.png
  - Suggested fix: Stop the div "Alexandra Montgomery-Smith" (`#app > div:nth-of-type(1) > div`) and the span "PRO" (`#app > div:nth-of-type(1) > span`) covering each other: keep them in normal flex layout (avoid absolute positioning or negative margins) or reserve space for both at this screen size.

### light/small/default-text, light/small/large-text, dark/small/default-text, dark/small/large-text

- **[high] overflow**: Element sticks out 41px past the right edge of the 375px-wide screen ("128 Notes 14 Lists 6 Friends"), so it is cut off or the page scrolls sideways.
  - Where: `#app > div:nth-of-type(2)` · "128 Notes 14 Lists 6 Friends"
  - Screenshot: shots/004-profile-light-small-default-text-overflow.png
  - Suggested fix: Make `#app > div:nth-of-type(2)` fit the screen width: drop fixed widths larger than 375px, use maxWidth: '100%' / flexShrink: 1, or let the row wrap.
...

## flow:invite a friend (/invite)

### light/small/default-text

- **[high] dead-loop**: Flow loops: after flow "invite a friend" step 4 (tap "Send invite") the app is back on the same screen as flow "invite a friend" step 2 (/invite), so flow "invite a friend" step 5 failed: expected "Invite sent to Sam" to be visible, but it never appeared (waited 2000 ms).
  - Suggested fix: tap "Send invite" should move the user forward; check where its handler navigates (it returns to /invite) and that the success state is saved before navigating.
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

Run it from your project root: if there is an Expo Router `app/` or `src/app/` folder, the routes are found automatically. Read `.screensweep/report.md` (or hand it to your agent).

> **Try it before it's published.** screensweep is not on npm yet, so `npx screensweep` will not find it. From a clone of this repo:
>
> ```sh
> npm pack
> npm install -g ./screensweep-0.1.0.tgz
> screensweep demo
> ```

## Usage

```text
screensweep demo       Serve the bundled demo app (planted bugs) and sweep it
screensweep run        Sweep your app and write .screensweep/report.md and report.json
screensweep baseline   Accept the last run's screenshots and issues as the baseline
screensweep report     Print the last report again
screensweep init       Write screensweep.config.json (and, with --agent, a Claude Code skill)
```

Every command takes `--help` and `--version`.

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
| `--concurrency <n>` | States swept in parallel (default 2) |
| `--json` | Print `report.json` to stdout instead of the summary |
| `-q, --quiet` | No progress lines |

`screensweep baseline` copies the last run's screenshots to `.screensweep/baseline/` and records its issues as known, so later runs show visual changes against those screenshots and only fail on new issues. If a baseline already exists it does a dry run and tells you what it would replace; add `--force` to replace it. `--rerun` sweeps first.

`screensweep init` writes `screensweep.config.json`. It never overwrites an existing file unless you pass `--force`, and `--dry-run` prints what it would write. `--agent` also writes `.claude/skills/screensweep/SKILL.md` (a [Claude Code project skill](https://code.claude.com/docs/en/skills)) telling the agent to run `npx screensweep run` after UI changes, read the report, fix and re-run until it exits 0.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | No new issues at or above `--fail-on` (`screensweep demo` also exits 0 when it ran) |
| 1 | New issues at or above `--fail-on` |
| 2 | Usage, config or environment problem: bad flag or config, URL not reachable, no Chrome, no report yet |

The default, `--fail-on high`, blocks only on near-certain breakage (see "Severity" below). Use `--fail-on medium` to also block on the likely problems, `--fail-on low` for everything, or `--fail-on none` to never fail.

### Severity

- **high** is kept for near-certain, user-visible breakage: text cut off by its container (no ellipsis), content sticking out past the screen edge, two controls on top of each other, text with contrast below 1.5:1 (it cannot be seen at all), an uncaught error or `console.error`, a failed `expect` or `tap` in a flow, and a `revert` that happened again when the flow was replayed.
- **medium** is for everything judged by a heuristic: overlap involving text, content under pinned bars, flicker, dead loops, WCAG contrast from 1.5:1 up to 3:1, WCAG 2.5.8 tap targets (below 24×24 CSS px), text that differs between light and dark mode, visual changes.
- **low** is for the rest: tap targets below Apple's 44×44 guideline, contrast between 3:1 and 4.5:1, short text, letters shaved at an edge, and any timing finding that was seen only once.
- **Timing findings are confirmed before they count.** Flicker, revert and dead-loop issues are replayed: a flow with one is run a second time (up to one step past the finding), and a screen with flicker on load is loaded a second time. If the second run does not see the same thing, the issue is reported as `low` with "Seen once".

### Output and colour

The terminal summary goes to stdout, progress lines go to stderr only when stderr is a terminal. Colour is used only on a terminal, and never when `NO_COLOR` is set.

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
| `checks` | all on | e.g. `{"contrast": false}`. Ids: `overflow overlap cutoff tap-target contrast console-error flicker revert dead-loop flow visual-diff content judge` |
| `ignore` | `[]` | Drop issues matching all given fields: `check`, `route` (`*` glob), `state` (glob), `selector`, `text` (substring). See also "Suppressing an issue" below |
| `flows` | `[]` | See below |
| `flowStates` | `"first"` | Flows run in the first state only; `"all"` or a list of state ids to run more |
| `burst` | `{"interval": 150, "duration": 1500, "onLoad": "first"}` | Timeline capture after each step; `onLoad` also watches route loads for flicker in the `first` state, `all` states or `none` |
| `settle` | `{"quiet": 400, "minWait": 500, "timeout": 8000, "spinnerTimeout": 1500, "loadTimeout": 60000}` | A screen is checked once at least `minWait` ms have passed since navigation, the DOM and network have been quiet for `quiet` ms while the page was free to draw frames (a frame gap over 200 ms, such as a big bundle still executing on a busy machine, does not count as quiet), something has rendered (a page with no text, image or canvas yet is still loading) and no loading marker is showing, up to `timeout` ms. Loading markers: `aria-busy="true"`, `data-slot="skeleton"` (shadcn/ui), `data-skeleton`, `data-loading="true"`, Tailwind's `animate-pulse`, Bootstrap's `placeholder-glow`/`placeholder-wave`, any class containing `skeleton` or `shimmer`, a class token `placeholder` (or `placeholder-…`), and `aria-hidden` blocks drawn with block characters or non-breaking spaces; an indeterminate `role="progressbar"` is waited for at most `spinnerTimeout` ms, because some spinners never stop. A screen still loading at the cap gets a note in the report. This is applied in every state, so results do not depend on `--concurrency` |
| `flicker` | `{"ignoreText": ["^(Loading\|Saving\|…)\\b"], "maxFlashMs": 1000, "revertAfterMs": 500}` | Regexes for text that is allowed to come and go; see the flicker and revert definitions below |
| `expectTimeout` / `stepTimeout` | `2000` / `3000` | ms to wait for an `expect` to hold / a tap or type target to appear |
| `deadLoop` | `{"attempts": 2}` | Taps tried before a `navigates` tap counts as dead |
| `visualDiff` | `{"threshold": 0.1, "maxDiffRatio": 0.002}` | pixelmatch colour threshold, and the share of pixels that may differ |
| `tapTarget` | `{"min": 44}` | Minimum tap size in CSS px |
| `failOn` | `"high"` | Same as `--fail-on` |
| `concurrency` | `2` | Same as `--concurrency` |
| `judge` | `{"model": "claude-sonnet-5-5", "maxScreens": 8, "maxTokens": 1024}` | Only used with `--judge` |
| `ios` | see the iOS section | Only used with `--driver ios` |
| `outDir` / `chromePath` | `.screensweep` / auto | Same as `--out` / `--chrome` |

### Suppressing an issue

Two ways, both explicit:

- In the config, by check id plus route, state, selector or text: `"ignore": [{"check": "overlap", "route": "/map", "selector": ".attribution"}]`. All given fields must match.
- In the page, with an attribute: `data-screensweep-ignore` on an element hides it and everything inside it from all layout checks (and from flicker and loading detection); `data-screensweep-ignore="contrast tap-target"` hides it from just the listed checks. In React Native, pass it through `dataSet={{ screensweepIgnore: '' }}` (React Native Web renders `dataSet` as `data-*` attributes).

Prefer fixing the cause; suppress only confirmed false positives.

### Flows

A flow is a named list of steps. The first step must be a `goto`.

| Step | Meaning |
| --- | --- |
| `{"goto": "/route"}` | Open a route |
| `{"tap": "Save"}` | Tap the element with that exact text. A partial (substring, case-insensitive) match is used only when no exact match is on the screen or can be scrolled to (an exact chip in a horizontal tab strip scrolled past it counts, and beats a "Walls" tab that contains "all"). Matches inside `inert`, `aria-hidden="true"` or `hidden` subtrees, or not rendered, are never tapped (React Navigation keeps an inactive tab's screen mounted, with the tab's title in its header). Of the rest, the first that is on screen and on top at its centre wins, preferring a control over plain text; then one reachable by scrolling; then one covered by something else (the tap then fails, and the report names what covers it) |
| `{"tap": {"testID": "send"}}` | Also `{"role": "button", "name": "Send"}`, `{"label": "…"}`, `{"placeholder": "…"}`, `{"selector": "css"}`. React Native's `testID` renders as `data-testid` on the web |
| `{"tap": "Next", "navigates": true}` | This tap should change the screen; if it does not, it is a dead tap, or a redirect loop if it navigated and came straight back |
| `{"type": {"target": "Display name", "text": "Sam"}}` | Fill a field found by label, placeholder or testID |
| `{"wait": 500}` | Wait in ms |
| `{"expect": "Saved"}` | Text must become visible within `expectTimeout`. Visible means: rendered (not `display: none`, `visibility: hidden` or fully transparent), not clipped away by a container, and either on the screen and not covered at its middle by something painted, or off the screen in content that can be scrolled to: a scroll view it is in, horizontal or vertical (a carousel's last card counts), brings it as far as that scroll view's own box, and the page brings it on screen if the page can scroll that way. A scroll view only reaches what lies in a direction it can still scroll: content before the start of a view that is at its start (a search bar slid up above its list, sticky or absolute) cannot be scrolled to and is not visible, nor is a sticky element moved outside its scroll view's box. A container that hides its overflow and cannot scroll on that axis clips it. Text in a fixed or sticky element that sits off the screen (a toast parked below it, a closed sheet moved off it by a transform, whatever scrolls inside it) is not visible, nor is text placed off the screen in a page that cannot scroll there (an app shell with `overflow: hidden`); the failure says it is in the page but not on the screen. Also `{"expect": {"testID": "tick", "visible": false}}` |
| `{"expect": "Saved", "watch": 1500}` | Once a plain `expect` passes, the flow moves straight on, and the expectation is watched in the background for `burst.duration` ms: it is checked again after every later step, and just before the next `tap`, `type` or `goto`, while the flow is on the same route; if the flow ends sooner, screensweep waits out the rest of that time and checks once more. If it no longer holds, that is a `revert` on the `expect` step. A change that happens after the next action has started is not reported (it cannot be told apart from what that action does), so to catch a value that reverts later, add a `wait` before the next action, or give the `expect` a `watch` in ms: the flow then holds there that long and checks it before going on (`"watch": 0` checks once, straight away). `transient` expects are not watched |
| `{"expect": {"text": "Saved", "match": "exact"}}` | How expected text matches: `word` (default: case-sensitive whole words anywhere in an element, so "Vegetarian" matches "Diet: Vegetarian" but not "Set vegetarian" or "Vegetarians"; apostrophes, quotes, emoji and right-to-left text work), `exact` (the element's whole text) or `substring` (case-insensitive). Text inside the control the flow just tapped counts only if the tap put it there ("Follow" becoming "Following", "✓ Correct" appearing in the chosen answer); text the control already showed before the tap does not (a "Set vegetarian" button cannot satisfy `{"expect": {"text": "vegetarian", "match": "substring"}}`). An expect that fails only for that reason is a `low` flow note suggesting a `role` or `testID` target, never a failure or a revert |
| `{"expect": "Copied!", "transient": true}` | Fine if it was on the screen (some of its box inside the viewport, after clipping) at any time since the last tap, type, goto or reload and went again (toasts, "Copied!"), including inside `role="status"`, `role="alert"` and `aria-live` regions, where accessible toasts live; `wait` and `expect` steps in between do not shorten that window |
| `{"reload": true}` | Reload the page |

After every `goto`, `reload`, `tap` and `type`, screensweep waits for the screen to settle and keeps recording for `burst.duration` ms, so it can see flicker and late reverts. For a `tap` or `type` that time is counted from when the page received the input, by the page's own clock, not from when screensweep started looking for the target. An `expect` adds no wait of its own once it passes (see `watch` above). When the next action (after any `expect` steps) taps something inside a toast or other live region (`role="status"`, `role="alert"`, `aria-live`: an Undo), the flow hurries: the screens in between are not checked for layout (a note in the report says which steps), the watch check before that tap is skipped, and other jobs hold back their screen captures until the tap is done. On a 2-CPU machine at concurrency 4, the time from a toast appearing to the tap on its Undo was 1.8 to 2.1 s with the load average at 11 to 17 (five runs each of two apps, with three busy loops added), and up to 3.4 s at 18 to 20: about `burst.duration` plus 0.3 to 2 s. There is no hard bound: a busier machine is slower still, so a toast that stays less than about 4 s can be gone before the tap (the failure then says the target moved away or went). Each new screen a flow reaches also gets the layout checks. A screen is new when its path, the text on the screen, or the position of that text (rounded to 16 px) differs from every screen already checked in that state, so a form lifted by a keyboard offset with the same text is checked too.

### What "large text" means on the web

iOS Dynamic Type and Android font scaling do not exist in a browser, so screensweep approximates them. In the large-text states it:

1. raises Chrome's default font size by `largeTextScale` (16px becomes 22px at 1.35, via the DevTools protocol's `Page.setFontSizes`), which scales `rem`, `em`, `%` and keyword font sizes; and
2. multiplies every `px` or `pt` `font-size` and `line-height` declaration by the same factor, in stylesheets (including rules React Native Web inserts at runtime) and in inline styles.

The viewport and device pixel ratio stay the same. 1.35 is roughly iOS's largest standard text size (xxxL) compared with the default (L); the accessibility sizes go much higher, so set `largeTextScale` to 2 or more if you support them. Sizes written with `calc()`, `clamp()` or viewport units are not scaled.

## The checks

Each issue has a check id, a severity, a message, where it is (CSS selector and text), a cropped screenshot with a red box, and a one-line suggested fix written for a coding agent.

Selectors are anchored on the nearest `data-testid` (React Native's `testID`), unique `id` or unique `aria-label` (`accessibilityLabel`) within five levels. React Native Web renders every `View` as an anonymous `<div>`, so when the element itself has none of those, the fix names it by its role and text first, so an agent can search the source for it: the link "Ravi Menon 2d Anyone up…" (`div > div > div:nth-of-type(5) > a`).

| Check | Severity | What it flags |
| --- | --- | --- |
| `overflow` | high; low when only the top or bottom edge of the letters is shaved (less than half the font size) | Text partly cut off by a container with `overflow: hidden`, measured on the visible characters (the space that hangs at a line break in `white-space: pre-wrap` text, React Native Web's `Text`, does not count), unless the cut is intended (`text-overflow: ellipsis`, `-webkit-line-clamp`, which is what `numberOfLines` renders to). Also text pushed entirely out of the side of a one-line row that hides its overflow (chips that do not wrap). Also elements sticking out past the left or right edge of the screen; several children of one container sticking out are one issue, on the container. Not flagged: fully hidden text (collapsed sections, scrolled-away rows, screen-reader-only text), and carousels: a scroll-snap or `aria-roledescription="carousel"` container, or a slide whose text fits inside it while the whole slide peeks out of the clipping container, where the slide is one of a single row of items side by side (a slider track), or one of several rows laid out column by column (a grid flowing by column, a wrapping column flexbox: a slider showing two rows of slides) or moved sideways as a whole (a track translated along x). Cells of a grid that fills row by row and wraps are not slides, so a grid made too wide is reported (see Limits) |
| `overlap` | high for two controls, and for a control completely covered by something that does not move away; medium when text is involved | A control hidden at its centre and corners by a painted element (a save bar drawn over the last field of a form that does not scroll) is reported however that element is placed (top, bottom, left, a transform or a negative margin, which the fix then names), unless it is a whole layer over their common parent (another screen kept mounted, a modal, the front of a swipe-to-reveal row), a floating layer, a bar pinned to the top or bottom edge of the screen over content that scrolls (that is `cutoff`), or some scroll container, or the page, brings the control out from under it. Points outside the control's own shape (rounded corners) are not tested. The ink of visible text, or the box of a control that draws one, covering another. Also a small opaque box that is not a control (a price pill, a badge, a chip; at most half the screen wide and 120 px high) painted over the letters of other text, found by hit-testing so a box drawn behind the text does not count. Thresholds: two controls must overlap by at least 8 px in both directions; when text is involved, text is measured per line, trimmed to the letters (not the line box), and the overlap must be at least 4 px across and 30% of the smaller font size down. There is no area-percentage rule. A control positioned over a scroll container it is not inside (`position: absolute`, or `relative` with an offset: the React Native floating action button next to a `FlatList`) is treated like a pinned bar: the container is measured where it is and scrolled to its end, and only content that no scroll position brings clear of the control is reported, with a fix giving the padding the list needs (for example "add bottom padding of at least 72px"). Content the control hides completely counts too, but only where the control itself is on top of it. Ignores floating layers (anything inside `role="menu"`, `listbox`, `dialog`, `alertdialog`, `tooltip`, a `popover`, or a positioned panel with a z-index and a shadow covering content that is not in it), parent/child, things hidden under something that paints (a modal backdrop, or the opaque front of a swipe-to-reveal row; items above or below the first screenful are scrolled into view for this test, with bars pinned by fixed or sticky positioning left out of it), icon-font glyphs (Private Use Area characters), emoji and one or two symbol characters on their own (a tab icon drawn as a `≡` glyph), an empty `role="slider"`/`progressbar` with no value (a painted background such as `@gorhom/bottom-sheet`'s), a label on its own form field (floating or notched labels), adornments inside a text field (a show-password button), controls that draw no box (a plain link is checked as its text, one rect per line), transparent "stretched link" overlays, and content under pinned bars (that is `cutoff`) |
| `cutoff` | medium; high for content below the bottom of a panel that cannot scroll or be dragged open; low for a panel that looks like a sheet resting at a snap point | Content below the bottom of the screen inside a positioned panel that starts on screen and runs past the bottom (a sheet placed at `top: 30%` on a small phone), when nothing scrolls it into view: high, one issue per panel, with a fix that limits its height and scrolls its content (a dialog keeps its place). A panel the user drags or expands is not reported: a pan surface (`touch-action: none`, `pan-y` or `pan-x`), a label or `aria-roledescription` naming a bottom sheet, drawer or handle (`@gorhom/bottom-sheet` labels its container "Bottom Sheet"), a `data-vaul-drawer`, `data-rsbs-*`, `data-bottom-sheet`, `data-sheet` or `data-drawer` attribute, on the panel, around it or next to it. A panel pushed down by a transform or cut off by its container, with none of those signs, is `low` with a fix that says to check that it expands. Content lifted above the top of an inner scroll view further than it can scroll (a `translateY` keyboard offset left on, a negative margin), with the cause named; a pull-to-refresh hint up there (text or a label about refreshing, or a progress indicator) is intended and skipped. Content under a sticky header inside a scroll view that is at its top (a negative margin sliding the first row under a `stickyHeaderIndices` or `SectionList` header, or the header's own negative bottom margin pulling the content up), with the margin named. A sticky bar at the bottom of a scroll view (a call-to-action bar) is not a header: what is under it while there is more to scroll to is fine, and it is only reported when the view cannot scroll any further. Content under a header pinned to the top at scroll 0, content still under a pinned bottom bar when scrolled to the very end, and content starting above the top of the screen (inside a panel pinned to the bottom, the fix suggests limiting the panel's height; inside another positioned dialog or panel, it names what puts the panel's top edge there: its top offset, vertical transform or negative margin). When a negative top margin is what pulls content up under the header or above the screen, the fix names that margin and the element it is on. Things deliberately drawn on top of a bar (an avatar overlapping a header) are found by hit-testing and skipped |
| `tap-target` | medium below WCAG 2.5.8's 24×24 CSS px; low below Apple's 44×44 (`tapTarget.min`) | WCAG 2.5.8 exceptions are applied: links inside a sentence (any inline wrapper such as a footnote `<sup>` counts) are skipped, and controls the browser draws itself (unstyled checkbox, radio, range, date, select) are at most low. The spacing exception is not applied, so this is stricter than WCAG there. React Native Web's `<Switch>` (40×20 on web) is judged at the 51×31 size of the iOS system switch, so it is at most low. A range input that does not take taps itself (`pointer-events: none`, the usual dual-thumb price slider) is judged by its thumb, measured by hit-testing. Disabled controls and checkboxes whose label is big enough are skipped. `low` ones that share one style (same element, classes and size, in the same kind of parent: every seat in a seat map) are one issue with a count, e.g. "30 tap targets with the same style (…) are 40×40px", with the shared style as its selector |
| `contrast` | high below 1.5:1 (invisible text); medium below 3:1; low between 3:1 and 4.5:1, for 1-2 character text (initials, counts) and over a varied background | Text below WCAG AA (4.5:1, or 3:1 for 24px+ or 18.66px+ bold). The background is read from the screenshot pixels behind the text (glyph and anti-aliasing pixels left out), so a sibling banner, an image or a gradient behind it is measured, not guessed; when those pixels agree with the CSS colour, the exact CSS colour is used. A background that is not uniform (photo, gradient) is reported as low with the worst-case ratio and a "check by eye" note. Emoji, icon glyphs and disabled controls are skipped. Same colour pair on one screen is one issue (text over a varied background is grouped separately, so its "check by eye" wording and `low` severity are never mixed with a solid-background finding) |
| `console-error` | high | Anything logged while the screen or flow step was showing, with the top stack frame for uncaught errors. Chrome's own request for a missing `/favicon.ico` is ignored |
| `flicker` | medium (low if seen once) | See the definitions below |
| `revert` | high (low if seen once) | An expected value that showed up after an action but was gone by the end of the burst, or was gone within `burst.duration` after its `expect` passed (before the next action; see `watch`), or after a later `wait`/`expect`/`reload` while still on the same route. Also, without an `expect`: after a tap or type, the screen showed a new value for at least `flicker.revertAfterMs` and then went back to what it showed before the action. Not when that "new" value is one the same screen already showed before the action (a status line that keeps changing by itself, such as "Sam is typing…") |
| `dead-loop` | medium; high when an `expect` then failed because of it (low if seen once) | See below |
| `content` | medium | Text that differs between light and dark mode on the same route, consistently in every light/dark pair (each phone size and text size). Content should not depend on the colour scheme; a dark-only branch with mock data is a classic slip. Text mentioning dark, light, theme, night, day or appearance is ignored |
| `flow` | high | An `expect` that failed, or a tap/type target that never appeared (the rest of that flow is then skipped). When the last action before a failed `expect` was a tap after which nothing in the page changed at all (no text, element or attribute), the message says so and the fix points at the tap's handler. A tap that something else on screen catches names what covers it; the fix differs for something visible (a cookie banner: move it, reserve space, or let the user dismiss it) and something invisible (a leftover overlay: remove it or stop it taking taps) |
| `visual-diff` | medium | More than `visualDiff.maxDiffRatio` of pixels changed against the baseline screenshot, or the screenshot size changed. A diff image is saved |
| `judge` | as returned | Only with `--judge`; marked "may be wrong" |

**Flicker**, from a timeline of the visible text recorded on every DOM change and every `burst.interval` ms:

- *A→B→A*: a piece of text disappears, different text shows in its place, then the original comes back. On a screen load any duration counts; after a tap or type it only counts when the swap lasted at most `flicker.maxFlashMs`. One event is reported once (not also as B→A→B).
- After a tap or type, if what the screen showed *before* the action comes back for good after the new value had been showing for at least `flicker.revertAfterMs` (500 ms), that is reported as a `revert` ("the change was undone"), not as flicker, because the fix is to stop the old value overwriting the new one. If the new value is one this screen already showed before the action, the screen is cycling by itself and nothing is reported.
- The window is the same length on every machine: exactly `burst.duration` from the action reaching the page (the input event of a tap or type, or the load event after a `goto`, a `reload`, a route load or a tap that opens a new document), however long finding the target or settling took, or however late the timeline is read. Each change is timed by the page when it happens (the DOM change), not when the timeline gets round to reading it, so a busy machine does not stretch or shrink a short swap. An `expect` or `wait` step's window is the step itself; it is judged as part of the last action if that acted on the same page, otherwise as idle time, where nothing can be "undone" (no `revert`). A tap that opens a new document is judged as a page load.
- The tapped control's own label changing and changing back ("Copy" → "Copied!" → "Copy") is button feedback and is never reported.
- *Appears then disappears*: text that was not there at the start shows up and is gone again by the end, having been visible for at most `flicker.maxFlashMs`. Digits are ignored for this rule so clocks and counters do not trigger it.
- The timeline is split wherever the URL changes, so the same text on a list and on the detail screen it opens is never flicker, and text replaced in place by new text (a placeholder title swapped for the real one) is progressive rendering, not "appeared then disappeared". Avatar fallbacks (1-3 characters inside an avatar or next to an image) are ignored, because initials are meant to give way to the photo. Strings that appear and disappear together are one issue.
- Text whose block is entirely off the screen (rows a virtualised list mounts and unmounts below the fold) is ignored. Text inside `role="status"`, `role="alert"`, `role="progressbar"`, `aria-live` regions and `aria-busy` subtrees is ignored (it is recorded separately, for `transient` expects), as is text matching `flicker.ignoreText` (by default anything starting with Loading, Saving, Sending, Submitting, Please wait, Redirecting or Updating). Going blank and coming back (a plain loading state) is not called flicker.

**Dead loop**, kept deliberately simple:

- A `tap` marked `"navigates": true` that navigates somewhere and is sent straight back (every main-frame navigation during the step is recorded): a *redirect loop*. The message names the route it bounced through, and the fix points at that route's redirect or navigation logic, not at the button.
- A `tap` marked `"navigates": true` that leaves the route and the visible text unchanged, with no navigation at all, after `deadLoop.attempts` taps: a *dead tap*.
- If the next step then fails because of the loop, that is added to the loop's message rather than reported again.
- A flow that ends up back on a screen it already visited (same route and same visible text), after a step on a different URL, and then fails its next step. A value that reverts on the same URL is a `revert`, never a loop. If the next step passes, going back is treated as intended (a Back button), so add an `expect` after any step that should move forward.

## Report format

`report.md` is grouped by screen, then by the set of states an issue appears in ("All 8 states", or the specific ones), most severe first.

`report.json` (`reportVersion` 1):

```text
{
  tool: "screensweep", reportVersion: 1, version, generatedAt, driver, url,
  routes: string[], skippedRoutes: [{pattern, file, reason}], states: string[],
  flows: string[], flowStates: string[], failOn, durationMs,
  summary: { screensChecked, total, new, known, bySeverity: {high, medium, low},
             newBySeverity: {...}, failing, exitCode },
  screens: [{ screen, path, state, screenshot, visibleText?, sourceFile? }],
  issues: [{ id, fingerprint, check, severity, screen, path, state, message, fix,
             selector|null, text|null, key, isNew, crop?, diff?, baseline?, states?, frames?,
             sourceFile? }],
  notes: string[]
}
```

`sourceFile` is the Expo Router file a route came from, when routes were discovered from `app/` or `src/app/` (also shown in `report.md` headings). `visibleText` (web driver only) lists the visible text on that screen and state when it was checked, one string per run of inline text, in document order; text in `role="status"`, `role="alert"`, `role="progressbar"`, `aria-live` and `aria-busy` regions is left out, as for flicker. It is whatever was on screen, so if you sweep a signed-in account it can contain personal data: treat `report.json` like a screenshot. `screen` is the route, or `flow:<name>` / `flow:<name> step N` for things found during flows. `fingerprint` is a hash of check, path, state and `key` (not the message), and is what `baseline` stores as known. Paths to screenshots, crops and diffs are absolute.

## The iOS driver (experimental)

`--driver ios` runs on macOS with Xcode. It opens each route as an Expo Router deep link with `xcrun simctl openurl`, sets `simctl ui <device> appearance light|dark` and `simctl ui <device> content_size large|extra-extra-extra-large`, freezes the status bar clock at 9:41, takes `ios.captures` screenshots `ios.captureInterval` ms apart with `simctl io <device> screenshot`, and restores the appearance and text size afterwards. Only image-based checks run: `visual-diff` against the baseline and `flicker` (the screen changing and changing back while idle). Flows are not run, because simctl cannot tap.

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

1. Routes come from `--routes`, the config, or the Expo Router file tree (index files, `(group)` folders, `[param]` and `[...rest]` segments with sample values; layouts, `+not-found`, `+html`, `+native-intent`, `+middleware` and `+api` files are not screens).
2. For each state, a Chrome context is opened through Playwright (`playwright-core`, using your installed Chrome) with the viewport, `prefers-color-scheme`, touch and mobile emulation. Two init scripts go in first: one records the visible text on every DOM change, the other (large-text states only) scales font sizes.
3. Each route is loaded, then screensweep waits until the DOM and the network have been quiet for 400 ms (ticking numbers and inline-style animation churn do not count) and no loading marker is showing. On the first state it also keeps watching for `burst.duration` to catch flicker on load.
4. A snapshot of positions, styles, clipping and hit-testing is taken in the page and the checks run on it in Node, with the full-page screenshot used for the contrast backgrounds; the screenshot is saved, cropped per issue, and compared with the baseline.
5. Flows run in their own browser contexts, recording the text timeline around every step.
6. Issues are deduplicated, fingerprinted, compared with the known list in the baseline, and written to `report.md` and `report.json`.

No telemetry. The only network calls are to your app, and to the Anthropic API when you pass `--judge`.

## Limits

- **The web driver checks the web build of your app.** For Expo that is React Native Web: close to the native layout but not identical (fonts, safe areas, native-only components and platform-specific files differ). It is a fast proxy for "what will the phone show", not a replacement for looking at the phone.
- **Large text is an approximation** of Dynamic Type (see above). Native-only behaviour such as `allowFontScaling={false}` or `maxFontSizeMultiplier` is not reproduced on the web.
- **The iOS driver is experimental and not yet verified on a real Simulator by the author.** It is built from documented `simctl` commands (cited in `src/drivers/ios.js`) and unit-tested against a fake exec that asserts the exact command lines, but I have not run it on a Mac. Treat bug reports about it as expected. Known risks: the first time a custom-scheme link is opened, iOS may ask "Open in …?", and every screenshot would then show that prompt (I could not confirm this from a doc; open each link once by hand if you see it); and spinners or looping animations change between captures, so image flicker is only `medium` and can be a false positive.
- **False positives are possible**, mainly: `overlap` for designs that deliberately layer text or put a small label box over the corner of a title (use an `ignore` rule or `data-screensweep-ignore`); `cutoff` for headers that are meant to float over content; `flicker` for carousels or rotating tips faster than the burst window, and for intended text that appears and vanishes within a second without an aria-live role; `revert` when an action is meant to show a value briefly and then restore the old one (other than on the tapped button itself); `dead-loop` when a flow returns to an earlier screen on purpose and the following step then fails for some other reason. `tap-target` uses 44×44 (Apple's guideline), stricter than WCAG's 24×24; anything between the two is only `low`.
- **`content` can be wrong** when a screen is meant to say something different in dark mode without using a theme word (dark, light, theme, night, day, appearance); suppress it with an `ignore` rule. **Replaying timing findings costs time**: a flow with a flicker, revert or dead-loop is run a second time (up to one step past the finding).
- **Severity is a policy, not WCAG.** Contrast between 3:1 and 4.5:1, contrast of 1-2 character text (avatar initials, badge counts) and contrast over a varied background are all reported, but only as `low`, and contrast from 1.5:1 to 3:1 is `medium`, so none of them fail a run at the default `--fail-on high` (only text below 1.5:1, which cannot be read at all, does). They are still WCAG AA failures; use `--fail-on low` if you need to catch them. The same goes for text whose letters are only shaved at the top or bottom.
- **Pixel-based contrast has blind spots**: text the same colour as part of its background (white text over a white patch of a photo) cannot be told apart from that background, so that patch is not judged; text with emoji falls back to the CSS background colours.
- **False negatives too**: overlap and clipping only look at text, controls and small opaque boxes over text, not images or icons (a photo or an icon covering text is not reported); a control fully hidden under something that is a whole layer over its parent, a floating layer, a pinned bar or part of a small component is treated as covered on purpose; `cutoff` does not scroll inner scroll containers for pinned bars (only for controls floating over them, see `overlap`), and rows of a virtualised list (`FlatList`) that are not rendered yet when the list is scrolled to its end are not seen; horizontal scroll containers are not scrolled; a panel running off the bottom of the screen inside or next to an element with a drag sign (a swipe-back wrapper with `touch-action: pan-y`, a map, which sets `touch-action: none`) is taken for a drag sheet and not reported at all; pixel flicker on the web (as opposed to text flicker) is not detected; when something too wide makes Chrome lay the page out wider than the phone and zoom it out, the overflow can go unreported in that state.
- **Heuristics with their own false-positive risks:** a control completely under a panel that is meant to sit over it until dragged away (a persistent bottom sheet over map buttons) is reported as covered (`high`). A sheet that peeks up from the bottom is recognised only by the signs listed under `cutoff`: one that is placed with a plain `top` or `bottom` offset and opened some other way (a gesture library that leaves no such sign) is reported as running off the screen (`high`), and a panel pushed down by a transform without such a sign is `low`. A row that deliberately hides chips past its end is reported as hiding them. A pull-to-refresh hint without refresh wording or a progress indicator is reported as content above the scroll view. Text cut off at the side of a container that hides its overflow is taken for a carousel slide, and not reported, when its block fits the text and is one of a single row of items, one of several rows laid out column by column, or part of a track moved sideways; so a carousel whose rows fill row by row and that has not been moved yet is reported (`overflow`, high), and a single row of cards made too wide is not. Use an `ignore` rule or `data-screensweep-ignore` for those.
- **Results can still vary with timing.** On the round 6, 7 and 8 reviewers' apps, run at `--concurrency` 1, 2 and 4 on a shared 2-CPU machine (load average 3 to 16), the issues found were identical, except one `low` tap target on a bottom sheet's handle that a round 6 run at concurrency 4 missed in one state, because the sheet's spring animation had not quite finished. On a busy machine the app's own timers run late, so timing findings (flicker, revert, dead-loop) and anything caught in the middle of an animation can still differ between runs. The number of checked flow screens can also differ by a few, because a flow screen counts as new when the text on screen or its layout differs from what the route showed (an inactive tab screen kept mounted, a value that changes by timing, an animation or an autoplay carousel caught mid-way).
- **Floating controls and swipe rows are measured by scrolling.** To judge a control floating over a list and anything above or below the first screenful, screensweep scrolls the container (or the page) in the page, hit-tests, and scrolls straight back within the same step. An app that reacts to scroll events by loading more content may see those scroll positions.
- **A value that comes back is not always a revert.** The timeline `revert` is not reported when the "new" value had already been on that screen before the action (for example a toggle flipped back and forth earlier in the same flow, then undone); an `expect` for the value still catches it.
- **"Changed nothing" is about the DOM.** A tap is called dead when no text, element or attribute changed in the page after it and it went nowhere. A tap on a native form control (checkbox, select, field, label) is never called dead, because its state changes without the DOM changing; a tap whose only effect is drawn on a `<canvas>` or a scroll would be.
- **Grouping tap targets by style is approximate.** Controls with the same tag, classes and size in the same kind of parent are one issue; controls styled only inline (no classes) are grouped by tag, parent and size, which can put two different controls of the same size in one group.
- **Which match a flow taps is a heuristic.** Hidden, inert and off-screen copies of the same text are skipped and an on-screen control is preferred, but if two visible controls show exactly the same text, the first in document order is tapped; use `{"role": …, "name": …}` or a `testID` to be exact.
- **Timing checks depend on timing.** Flicker, revert and dead-loop watch a window of exactly `burst.duration` ms (1.5 s by default) after each action or load; something that changes later is missed unless your flow waits for it (a `wait` step, or an `expect` with `watch`). The window does not grow on a slow machine, but a busy machine can still delay the app's own timers and so change what happens inside it.
- **Visual diff needs a stable environment.** Fonts and Chrome versions differ between machines, so a baseline made on a Mac will differ on Linux CI. Make the baseline where you compare.
- **`--judge` is optional and off by default.** It sends screenshots to the Anthropic API, costs money, and its findings can be wrong; they are labelled as such. The core checks never need it. It was tested with a mocked API, not against the live one.
- **Tested against a real Expo Router app.** The default `create-expo-app` template (Expo SDK 58, React Native Web 0.21) was swept both through `npx expo start --web` and as an `expo export --platform web` build; this is an opt-in test (`test/expo.test.js`) because installing Expo takes minutes. On that template screensweep found the top tab bar sticking out past the right edge on a 375px phone (further with large text) and several controls 27–35px tall (`low` tap-target issues), and nothing else. The eight independent reviews also swept the `--template tabs` app (including a flow that switches tabs and back), an Expo Router shop with nested stacks, tabs with badges, `@gorhom/bottom-sheet` sheets and flows, an Expo app rebuilt with a drawer and a stack (with flows), an MUI 7 app, a Tailwind/shadcn/Radix app, static shop, fitness, chat and mobile-style apps, a banking app with swipe-to-reveal rows, a travel booking app with a seat map, a recipe app, an Expo Router app with a Drawer containing Tabs and a floating button over a `FlatList`, an Expo Router marketplace with infinite scroll, a `SectionList`, an inverted chat and a toast host, library, parking and messaging apps shaped like React Native Web output, an Expo Router garden app with `@gorhom/bottom-sheet`, `stickyHeaderIndices`, `RefreshControl` and an inverted chat, plant-care, transit, chat and events apps, and a swim-spot app with a custom peeking sheet and a horizontal tide row, an expenses app with an Undo toast, a recipe site with an autoplay carousel, a course app with a sticky call-to-action bar, a climbing-gym app with a sideways tab strip and an Undo toast, a shop with a two-row slider and an optimistic promo code, a reader with a three-column pager and an events app with a date strip scrolled on load; after the fixes those have nothing above `low` in all 8 states (the built ones are opt-in tests in `test/review.test.js`, `test/round3.test.js` and `test/round4.test.js`; the static ones are committed fixtures). Where a reviewer's clean app had a real bug that screensweep reported (a chat composer without `min-width: 0`, dialog inputs without `w-full`, white text on light red and pink buttons in dark mode, a "Jump to latest" button covering the last message while already at the bottom), the copy used for these checks has it fixed (and the committed fixture says so). Swept with every route, the drawer app still reports a real `medium` overlap on its home screen (the template's hero title spills onto the next line under the drawer header on a small phone with large text).
- **Loading detection is heuristic.** A screen is checked once nothing is changing and no `aria-busy`/skeleton marker is showing. A loading state with no marker that stays still for longer than `settle.quiet` (400 ms) after the first `settle.minWait` (500 ms) will be checked as if it were the final screen. Conversely, a permanent element that looks like a loading marker (an `animate-pulse` "live" dot, a class named `placeholder`) makes every visit wait `settle.timeout` and adds a note; mark it with `data-screensweep-ignore` and it is no longer treated as loading.
- A cold Expo dev server bundles on the first request, which can take a minute; screensweep waits up to `settle.loadTimeout` (60 s) and retries once.

## Contributing

```sh
npm install
npm run lint
npm test              # unit tests, real-Chrome fixture tests and end-to-end CLI tests (a few minutes)
npm run coverage      # the same with coverage
```

Tests need Chrome or Chromium (set `SCREENSWEEP_CHROME` if it is not in a standard place). The real-Expo test is opt-in: export an Expo Router project with `npx expo export --platform web` and run `SCREENSWEEP_EXPO_APP=/path/to/project npm test`. `test/review.test.js` sweeps the round 1 and 2 reviewers' apps (`test/fixtures/review/`) and two clean apps of my own (`test/fixtures/apps/`); `test/round3.test.js` sweeps the round 3 regression pages (`test/fixtures/round3/`) and the round 3 reviewer's apps (`test/fixtures/review3/`, flows included); `test/round4.test.js` does the same for round 4 (`test/fixtures/round4/`: floating buttons over lists, swipe rows, a visible banner, a dead button, a negative margin, a seat map; `test/fixtures/review4/`: the round 4 reviewer's bank app and planted bugs), and `test/round5.test.js` for round 5 (`test/fixtures/round5/`: accessible toasts, wrapped `pre-wrap` cards, a form under a save bar, a sheet off the bottom, content above an inner scroll view, chips; `test/fixtures/review5/`: the round 5 reviewer's parking app and planted bugs), `test/round6.test.js` for round 6 (`test/fixtures/round6/`: peeking sheets, covered controls, off-screen toasts, a sticky header in a scroll view, a keyboard offset after typing, a pull-to-refresh hint; `test/fixtures/review6/`: the round 6 reviewer's probes, a transit app and planted bugs), `test/round7.test.js` for round 7 (`test/fixtures/round7/`: horizontal scroll rows, closed sheets with a scrolling list, an Undo toast, a sticky bottom bar, negative margins on a cover, a grid made too wide, a tap that lands late; `test/fixtures/review7/`: the round 7 reviewer's probe, four apps and planted bugs), and `test/round8.test.js` for round 8 (`test/fixtures/round8/`: a sideways chip strip, search bars slid above their list, a two-row slider, optimistic updates rolled back, a closed sheet on a scrolling page, an Undo toast; `test/fixtures/review8/`: the round 8 reviewer's probes, four apps and planted bugs). The built third-party apps are opt-in through `SCREENSWEEP_REVIEW_MUI_DIST`, `SCREENSWEEP_REVIEW_EXPO_TABS_DIST`, `SCREENSWEEP_REVIEW_SHAD_DIST` (paths to their `dist/` folders), and `SCREENSWEEP_REVIEW_EXPO_DRAWER`, `SCREENSWEEP_REVIEW_EXPO_SHOP` and `SCREENSWEEP_REVIEW_EXPO_CLUB` (project folders with `dist/` and `flows.config.json`).

Bugs and false positives are the most useful reports: please include the `report.json` entry and, if you can, a small HTML page that reproduces it. The fixture pages in `test/fixtures/site/` are the model.

## License

MIT, see [LICENSE](LICENSE).
