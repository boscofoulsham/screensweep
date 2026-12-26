# Reading a screensweep report

You are a coding agent working on an app. You ran `npx screensweep run` (or the person did) and have `.screensweep/report.md` and `report.json`. This guide says how to act on them. `npx screensweep guide` prints this same text.

The report has two parts, and they are handled differently.

- **Issues** are exact checks. screensweep measured them; it did not guess. Each has a severity (high, medium, low), says what is wrong and where, and has a suggested fix. They decide the exit code. Fix them in the code, highest severity first.
- **Notes** are things screensweep saw but cannot judge, because the answer depends on what the app is meant to do. A value that comes back after a tap can be a bug or an optimistic update rolled back on purpose; text hidden by a container can be a bug or the next slide of a carousel. Each note says what was observed, where, at which step, with screenshots. Notes have no severity and no fix, and never change the exit code. You judge them.

## How to work

1. Fix the issues first. Re-run until the exit code is 0 (or until what is left is something the person has to decide, such as a visual change against the baseline).
2. Then go through the notes, one kind at a time, in the order of this guide. For each note:
   - read the `observed` sentence, the step and the element;
   - open its evidence (paths are relative to `report.md`): `before`, `during` and `after` are crops around the element for `revert` and `flicker`, with a red box; `crop` is the element on the screen for the other notes; `marker`, when the element is off the screen, is the whole screen with a red arrow at the edge pointing to where it is; `screenshot` is the whole screen. `during` is only there when a screenshot was taken while the text showed; if it is missing, use the `On screen` sequence, which gives the times;
   - read the code of that screen;
   - decide: **a bug** (fix it), **intended** (leave it), or **unsure** (ask the person).
3. Never decide "intended" just because it is convenient. Decide it from the code: a rollback is intended when the code rolls back on purpose and tells the user; a slide is intended when it is part of a carousel the user can move.
4. When you are unsure, do not guess. Collect your questions and ask the person in one message. Quote the note and say what you found in the code, for example: "On /tasks, 'Fence repair: done ✓' flips back to 'to do' 1.7 s after Mark done, and nothing on screen says why. I cannot find code that undoes it on purpose. Is a sync expected to reject this, or is it a bug?"
5. When a note is judged intended and will keep coming back, you may add an `ignore` rule to `screensweep.config.json` for that note only (by `check` set to the note kind, `route`, and `text` or `selector`), and tell the person you did. Do not ignore whole kinds.
6. Read "Messages" at the end of the report too. If a browser dialog opened (`alert`, `confirm`, `prompt`), screensweep answered OK; what followed is the OK path.
7. At the end, tell the person what you fixed, what you judged intended and why, and what you are asking.

A note seen in only some states (say, large text only) is a strong hint: something about that state (longer text, a smaller screen) triggers it. `revert` and `flicker` notes can differ from run to run; one that appears once is still worth reading. The same note on several screens or states is listed once with all of them.

## The note kinds

### revert

**What it means.** After an action (a tap or typing), the screen showed new text, and then the text it showed before came back (the new text had been showing for at least `flicker.revertAfterMs`, 500 ms by default). Or: an `expect` passed, and a moment later what it expected was gone again.

**How to judge.** Find the code that handles the action and everything that can write that value afterwards: a fetch or refetch, a cache, a subscription, an effect that re-runs, a timer.

- **A bug** when the new value is lost silently: a stale response overwrites it, an effect re-runs with old data, a cache is read after the save. Typical sign: nothing on the screen tells the user anything. Also a bug when the app shows success ("Saved") and the value goes back anyway.
- **Intended** when the app updates optimistically and rolls back on an error on purpose, and tells the user why at the same moment (an alert, an inline error such as "That slot just went", a toast that explains it). Check the code: there is an error path that restores the old value and shows a message.
- **Unsure** when the value goes back with no message and you cannot find why.

**Worked example 1: a real revert.**
Note: `flow:save nickname`, step `tap "Save"`: *After the action the screen showed "Nickname: Bo" for 1001 ms, then "Nickname: Al" (what it showed before) came back.* On screen: `0 ms: "Nickname: Al"; 40 ms: "Nickname: Bo"; 1041 ms: "Nickname: Al"`. The `during` screenshot shows "Bo" and a "Saved" toast; `after` shows "Al".
In the code, `onSave` sets the nickname and shows "Saved", and a `useEffect` refetches the profile one second later from a cache that still has the old name. Nothing reports an error. **Verdict: a bug.** Fix: update the cache with the saved value (or refetch after the save resolves), so the saved value is the source of truth.

**Worked example 2: an optimistic rollback with an error.**
Note: `flow:late slot`, step `tap "18:00"`: *After the action the screen showed "Booked for 18:00" for 900 ms, then "No booking yet" (what it showed before) came back.* The `after` screenshot shows a red alert, "That slot just went. Pick another time."
In the code, `book()` sets the booking optimistically, the request fails with 409, the `catch` restores the previous booking and shows that alert. **Verdict: intended.** Leave it. If the flow expected the booking to succeed, the flow is out of date, not the app.

### flicker

**What it means.** Text was replaced by other text and came back, or appeared and was gone again within `flicker.maxFlashMs` (1000 ms by default). "while the screen loaded" means it happened right after the screen opened.

**How to judge.**

- **A bug** when the user briefly sees something wrong or contradictory: a default or stale value rendered before the real one ("Invite Sam" before "You + Sam"), an empty state before the data ("Inbox empty" or "No messages yet" for 250 ms while items exist: render nothing or a loading state until the data is there), a card that appears and is removed by a second render, a button label that jumps.
- **Intended** when it is a deliberate transient state: a loading or progress message, a skeleton swapped for content, a "Copied!" or "Saved" confirmation that comes and goes, a value that animates on purpose.

**Worked example 3: a real flicker vs loading.**
Note A: `/friends`, while the screen loaded: *"You + Sam" was replaced by "Invite Sam" for 345 ms, then came back.* The code renders the group from a cache, then fetches; the cache entry still says Sam has not joined. The user sees a wrong state for a third of a second. **Verdict: a bug.** Fix: do not render the stale cached state as fact; show a placeholder until the fetch resolves, or keep the cache up to date.
Note B: `/inbox`, while the screen loaded: *"Fetching messages" appeared for 420 ms and then disappeared.* The code shows that text while the request is in flight, then renders the list. **Verdict: intended.** Leave it. (Text starting with Loading, Saving, Sending, Submitting, Please wait, Redirecting or Updating is already left out; `flicker.ignoreText` in the config can add more.)

### clipped

**What it means.** Text is hidden, entirely or in part, by a container that hides its overflow, but not in a way the exact `overflow` check can call a bug: the text fits its own box and its box sits across the container's edge, or something between them is moved by a transform or a position, or code has scrolled the container (the note names it and gives the transform or the distance).

**How to judge.** Look at the container and what moves its content.

- **Intended** when the container is a carousel, a pager, a tab view or a drawer: its slides, pages or panels are hidden until the user swipes, taps a tab or opens it. The transform (for example `matrix(1, 0, 0, 1, -375, 0)`, a shift of one screen width) or a container scrolled by code is the sign, and so is code that moves it on a tap or a swipe.
- **A bug** when the content is cut although the user cannot move it: a row of chips that is too wide for the screen, a grid of fixed-width columns cut at the edge of a tab page, a slide whose own content is wider than the slide.
- **"Is still hidden"** means other texts that were hidden with it have appeared since, as when a tab was opened. Intended for the next slides of a carousel. A bug when the text belongs to the page that is now open.

**Worked example 4: a clipped element vs a carousel or tab-view track.**
Note A: `/`, all 8 states: *"Stair climb" (and 3 more texts) is hidden entirely by `#featured`, which hides its overflow: up to 232px past its edge.* The code renders a carousel with a "More" button that moves the track by `translateX`. **Verdict: intended.** Those are the next slides.
Note B: flow `monthly`, step `tap "Monthly"`: *"March: 51 km" (and 1 more text) is partly cut off by `#pager`, which hides its overflow (41px past its edge); the text fits its own box: its box is what sits across the edge; between them, `#track` is placed by transform matrix(1, 0, 0, 1, -375, 0).* The pager has moved to the Monthly tab (the transform is one screen width, so the tab itself is in place), but the grid on that tab has three fixed 140 px columns, 436 px on a 375 px screen. The third column is cut and the user cannot reach it. **Verdict: a bug.** Fix: make the columns flexible (`minmax(0, 1fr)`, or `flex: 1` with `minWidth: 0`), or let them wrap.

### unreachable

**What it means.** Text or a control is rendered (not `display: none`, not `visibility: hidden`, not transparent) and not inside `inert`, `hidden` or `aria-hidden="true"` content, but a person cannot see it: something hides it or it is off the screen, and scrolling did not change that. Content behind an open dialog, sheet or drawer, a visually hidden link, and a header that comes back with one scroll are not reported. The note says where the box is, what is on top of it (now, or once it is scrolled as far into view as it goes), what places it (a transform or a position) and how far its scroll view is scrolled. When the cover is a live region, the note names it with its text: *"Turnstone" is under "Teal released Undo" (…, a live region: a toast or a banner)*.

**How to judge.**

- **Intended** when it is something closed on purpose: a toast or snackbar parked below the screen after it hid, a bottom sheet resting off screen until opened, a drawer slid away, a "Skip to content" link that slides in on focus. Closed panels should be hidden properly while closed (`aria-hidden="true"` and `inert`, or `display: none` after the animation), so screen readers and keyboard users do not reach them; you may add that, and the note goes away.
- **Intended** when the cover is a toast that goes away by itself after a few seconds. Check the code for the timer.
- **A bug** when the cover stays: a cookie or offline banner over the last button, a tab bar over the last rows of a list with no bottom padding.
- **A bug** when the user needs it and cannot get to it: a header or search panel lifted above the top of its list by a class that never changes, a panel taller than the screen that does not scroll, content above a list that starts scrolled to the end.

**Inverted lists.** A chat list drawn upside down (React Native's `FlatList inverted`, which React Native Web renders with `transform: scaleY(-1)` on the list and each row) is handled by the browser's own scrolling, so its older messages are reachable and are not reported. If you see a note on an inverted list, it is about something else (usually a panel over it); read the transform it names.

**Worked example 5: an inverted list.**
Note: none. In a chat built with `FlatList inverted`, the oldest message (visually at the top, reached by scrolling up) gives no note, and no exact check fails, because screensweep scrolls the way the browser does and the browser understands `scaleY(-1)`. If instead you get an `unreachable` note for a message in an inverted list, check whether the list is really scrollable to it (a fixed height on the list, `overflow: hidden` on the scroll view) before blaming the tool.

### sticky

**What it means.** An element with `position: sticky` is entirely outside the visible part of the scroll view it sticks in, past the edge it sticks to (a bottom bar below the list, a header above it), at the scroll position the screen is at. The note gives its `top`, `bottom` and transform.

**How to judge.** A sticky element is meant to stay in view while its list scrolls. When it is out of view on its own edge, either it is collapsed on purpose or it never slid in.

- **Intended** for a collapsible bar that hides on purpose: a header that slides up as the user scrolls down and comes back on scroll up, a search bar that only opens on a tap. If it is hidden while closed, add `aria-hidden="true"` and `inert` while it is closed; the note then goes away.
- **A bug** when it should be showing now: a selection bar that should slide up after the user selected something, a sticky "Checkout" button pushed under the tab bar by a transform, a class name in the code that does not match the CSS.

**Worked example 6: a sticky or collapsible bar.**
Note A: `/select`, all 8 states: *The sticky element "Delete 0 selected" (top: auto, bottom: 0px, transform matrix(1, 0, 0, 1, 0, 61.6)) is not in view where it sticks. It sits at y 616 to 672, outside the visible box of `#sc` (y 56 to 610), which is scrolled to 0 of 764px.* With nothing selected, a hidden selection bar is fine. But the bar should come up once a receipt is selected, so read what selecting one does: the code adds the class `shown`; the CSS slides the bar up for `.selbar.on`. **Verdict: a bug** (wrong class name). Fix the class, and hide the bar properly while nothing is selected.
Note B: `/inbox`: *The sticky element "Recent searches" (top: 0px, transform matrix(1, 0, 0, 1, 0, -80.3)) is not in view where it sticks.* The code moves the search panel up by its own height until the user taps Search, and opening it works in the flow. **Verdict: intended** (a collapsible bar). Add `aria-hidden="true"` and `inert` while it is closed.

### covered

**What it means.** On the screen, something is painted over part of the letters of a text (at the share of the tested points given). Anything that scrolling would move apart (a pinned bar, a floating button over a list), toasts, open dialogs, sheets and drawers, and translucent backdrops are not counted.

**How to judge.** A bug when two things collide by accident: a badge on top of a name that has grown, a price pill over a title at large text, an absolutely placed label over content. Intended when the overlap is designed (an avatar that deliberately overlaps a banner edge, an icon placed on an image). Check whether it happens in all states or only with large text or the small phone.

### sideways

**What it means.** The page can be scrolled sideways, and the element that sticks out past the screen edge is placed by a transform or a position, so the exact `overflow` check does not judge it. A drawer parked off the side, a positioned decoration, an off-screen carousel track are common causes.

**How to judge.** It is almost always unwanted for the page to scroll sideways on a phone; the question is only what to change. If the thing is parked on purpose (a closed drawer), clip it: `overflow-x: hidden` (or `clip`) on its container, or `display: none` when closed. If it should be on the screen, fix its width or position.

### background

**What it means.** A text's contrast could not be checked exactly: its colours include an image, gradient, filter, blend mode or text shadow, the screenshot shows a different colour behind it than the styles say (something else is drawn there), or the background behind it is not one colour. In the screenshot, at least one colour behind it falls short of WCAG AA; the note gives that ratio. When the note gives no ratio, nothing could be measured (too few pixels, or only emoji and symbols): look at the crop.

**How to judge.** Open the crop. A bug when the text really is hard to read there (light text on a light part of a photo, grey on a coloured bar that sits under it). Intended only when the text is readable over every part of its background; otherwise add a scrim, a text shadow, or move the text onto a solid area.

### loop

**What it means.** During a flow, after a tap (or when a step failed), the app showed the same screen, with the same path and text, as it did earlier in the flow, after having been on another path in between.

**How to judge.** A bug when a step that should move the user forward sends them back (a submit that navigates to the start, a guard that redirects back, a success state not saved before navigating). Intended when going back is the point of the step (a Done or Back button). The flow's own failed `expect` (an issue) usually tells you which.

### no-change

**What it means.** After a tap, nothing in the page changed: no text, no element, no attribute, no inline style, no scroll position, and no navigation.

**How to judge.** A bug when the tap should have done something: the handler is not attached, is attached to another element, returns early, or a stale closure makes it do nothing. Intended for a control that is already in the state the tap asks for (tapping the tab that is already selected), or one that changes something screensweep cannot see (a native share sheet, a clipboard write). Check the handler.

### request

**What it means.** The server answered a request with HTTP 400 or above, or did not answer. The note gives the method, the URL and the answer.

**How to judge.** Look at the `after` screenshot and at the code that sends it. Intended when the flow is about that answer and the user is told: a wrong password (401), a form the server rejects (422), a slot that has gone (409). A bug when nothing on the screen says so, when a file of the app itself is missing (an image, a script), or when the flow expected the request to work.

### content

**What it means.** The same screen shows different text in dark mode and light mode, on every phone size and text size swept (text about the theme itself is left out; a number counts when two sizes or more show the same difference).

**How to judge.** Almost always a bug: a dark-mode branch renders a copy of a component with different data or copy. Intended only when the text is about the theme on purpose.

### judge

**What it means.** With `--judge`, a Claude model looked at a screenshot and described something it thought looked wrong. It is another model's opinion, and it can be wrong.

**How to judge.** Look at the screenshot yourself. Treat the note as a pointer, not as evidence. Fix it only if you can see the problem and find its cause in the code.

## The exact checks, briefly

The README defines each one exactly. In short: `overflow` (text cut off by its own container, text running past its own box, elements past the screen edge in normal flow), `tap-target` (under 44 px, medium under 24 px), `contrast` (below WCAG AA on a settled screen, when the styles and the screenshot agree), `console-error` (the app's own `console.error`, or an uncaught error), `flow` (a `tap`, `type` or `expect` step that failed, with the reason), `visual-diff` (against the accepted baseline). A flow step does exactly what Playwright does, so read a failure as you would a failing Playwright test: the reason in the message is Playwright's. It can mean one of three things:

- **A bug in the app:** the element never comes, is disabled, or something is on top of it (`<div class="veil"></div> intercepts pointer events`).
- **A flow to fix:** `"Delete" matches 2 elements: say which` (add `role` and `name`, a `testID`, a `selector` or `nth`), or `a target matches whole, and this only contains it` (write the whole text). Change the flow, not the app. The same when the app changed on purpose; say so.
- **A toast that had gone:** a step after a tap only starts after the previous step's `burst.duration` and the look at the screen. Check how long the toast stays before changing the app.
