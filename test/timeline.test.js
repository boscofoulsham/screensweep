import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyseFlicker, windowEntries, screenIdentity, compileIgnore, normDigits, contentByScheme } from '../src/timeline.js';

const T = (t, ...texts) => ({ t, texts });
const ignore = compileIgnore(['^(Loading|Saving)\\b']);

test('A→B→A on load is a flicker, with both states named', () => {
  const issues = analyseFlicker([T(0), T(10, 'Friends', 'You + Sam'), T(300, 'Friends', 'Invite Sam'), T(650, 'Friends', 'You + Sam')], { kind: 'load' });
  assert.equal(issues.length, 1);
  assert.match(issues[0].observed, /"You \+ Sam" was replaced by "Invite Sam" for 350 ms, then came back/);
  assert.deepEqual(issues[0].sequence, [{ ms: 0, showing: [] }, { ms: 10, showing: ['You + Sam'] }, { ms: 300, showing: ['Invite Sam'] }, { ms: 650, showing: ['You + Sam'] }]);
  assert.equal(issues[0].kind, 'flicker');
  assert.equal(issues[0].severity, undefined, 'a note: no severity');
  assert.equal(issues[0].fix, undefined, 'a note: no fix');
});

test('numbers that bounce back count as flicker (raw digits are compared)', () => {
  const issues = analyseFlicker([T(0, '3 friends'), T(300, '0 friends'), T(600, '3 friends')], { kind: 'load' });
  assert.equal(issues.filter((i) => i.key.startsWith('flicker|')).length, 1);
});

test('appears then disappears is reported, unless it lasted longer than maxFlashMs', () => {
  const states = [T(0, 'Today'), T(300, 'Today', 'Your streak: 5 days'), T(900, 'Today')];
  const issues = analyseFlicker(states, { kind: 'load', maxFlashMs: 1000 });
  assert.equal(issues.length, 1);
  assert.match(issues[0].observed, /appeared for 600 ms and then disappeared/);
  assert.equal(analyseFlicker(states, { kind: 'load', maxFlashMs: 500 }).length, 0);
});

test('no false positives: loading text, ticking clocks, plain progress, blank flashes', () => {
  // Loading text that goes away (ignored pattern).
  assert.deepEqual(analyseFlicker([T(0), T(10, 'Loading…'), T(300, 'Inbox')], { kind: 'load', ignore }), []);
  // A clock: every value appears and disappears, but digits are normalised for that rule.
  assert.deepEqual(analyseFlicker([T(0, 'Elapsed 0.1s'), T(100, 'Elapsed 0.2s'), T(200, 'Elapsed 0.3s'), T(300, 'Elapsed 0.4s')], { kind: 'load' }), []);
  // Monotonic loading: A then A+B then A+B+C.
  assert.deepEqual(analyseFlicker([T(0, 'A'), T(100, 'A', 'B'), T(200, 'A', 'B', 'C')], { kind: 'load' }), []);
  // Blank and back (a reload-style flash) is not called a content flicker.
  assert.deepEqual(analyseFlicker([T(0, 'Save'), T(100), T(200, 'Save')], { kind: 'load' }), []);
  // Too few states.
  assert.deepEqual(analyseFlicker([T(0, 'A'), T(1, 'B')], { kind: 'load' }), []);
});

test('after an action, long-lived feedback ("Copied!") is not flicker but a quick bounce is', () => {
  const copied = [T(0, 'Copy link'), T(10, 'Copied!'), T(1510, 'Copy link')];
  assert.deepEqual(analyseFlicker(copied, { kind: 'action', maxFlashMs: 1000, feedback: ['Copy link'] }), []);
  const bounce = [T(0, '3 friends'), T(10, 'No friends yet'), T(210, '3 friends')];
  assert.equal(analyseFlicker(bounce, { kind: 'action', maxFlashMs: 1000 }).length, 1);
});

test('windowEntries keeps the state just before the window', () => {
  const log = [T(0, 'a'), T(100, 'b'), T(200, 'c')];
  assert.deepEqual(windowEntries(log, 150).map((e) => e.texts[0]), ['b', 'c']);
  assert.deepEqual(windowEntries(log, 0).map((e) => e.texts[0]), ['a', 'b', 'c']);
});

test('screen identity ignores order and digits', () => {
  assert.equal(screenIdentity('/a', ['x', 'Updated 3s ago']), screenIdentity('/a', ['Updated 9s ago', 'x']));
  assert.notEqual(screenIdentity('/a', ['x']), screenIdentity('/b', ['x']));
  assert.equal(normDigits('v1.2, 438 of 1,204'), 'v#, # of #');
});

test('after an action, the old value coming back for good is a revert, phrased the right way round', () => {
  // Tap "Set vegetarian": the diet changes, then a stale update puts the old value back (any duration).
  const states = [T(0, 'Diet: Omnivore', 'Set vegetarian'), T(10, 'Diet: Vegetarian', 'Set vegetarian'), T(1200, 'Diet: Omnivore', 'Set vegetarian')];
  const issues = analyseFlicker(states, { kind: 'action', maxFlashMs: 1000, feedback: ['Set vegetarian'] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'revert');
  assert.equal(issues[0].observed, 'After the action the screen showed "Diet: Vegetarian" for 1190 ms, then "Diet: Omnivore" (what it showed before) came back.');
  assert.equal(issues[0].fix, undefined, 'no fix: it may be an optimistic update rolled back on purpose');
  assert.deepEqual(issues[0].sequence, [{ ms: 0, showing: ['Diet: Omnivore'] }, { ms: 10, showing: ['Diet: Vegetarian'] }, { ms: 1200, showing: ['Diet: Omnivore'] }]);
  // Shorter than flicker.revertAfterMs: a flash, so a flicker note instead.
  assert.equal(analyseFlicker([T(0, 'A'), T(10, 'B'), T(300, 'A')], { kind: 'action', revertAfterMs: 500 })[0].kind, 'flicker');
});

test('one event is reported once, not as both A→B→A and B→A→B', () => {
  // Join → Member (the action) → Join (glitch) → Member.
  const states = [T(0, 'Join group'), T(10, 'You are a member'), T(400, 'Join group'), T(700, 'You are a member')];
  const issues = analyseFlicker(states, { kind: 'action', maxFlashMs: 1000 });
  assert.equal(issues.length, 1);
  assert.match(issues[0].observed, /"You are a member" was replaced by "Join group" for 300 ms, then came back/);
});

// ---- Round 2 review regressions ----
const U = (t, url, ...texts) => ({ t, url, texts });

test('N4: the same text on a list and on the detail it opens is not a flicker (timeline split at URL changes)', () => {
  const entries = [
    U(0, '/notes', 'Notes', 'Running plan', '5k easy, 8k tempo, 12k long run'),
    U(10, '/note/1', 'Note'),
    U(310, '/note/1', 'Running plan', '5k easy, 8k tempo, 12k long run'),
  ];
  assert.deepEqual(analyseFlicker(entries, { kind: 'action' }), []);
  // Without URLs (the old behaviour) the same timeline looked like A→B→A.
  assert.equal(analyseFlicker(entries.map(({ url: _url, ...e }) => e), { kind: 'action' }).length, 1);
});

test('a placeholder replaced in place by new text is progressive rendering, not "appeared then disappeared"', () => {
  const B = (t, texts, boxes) => ({ t, texts, boxes });
  const entries = [B(0, [], []), B(50, ['Note'], [[16, 10, 200, 24]]), B(530, ['Running plan'], [[16, 10, 200, 24]])];
  assert.deepEqual(analyseFlicker(entries, { kind: 'load' }), []);
  // Something that vanishes and is not replaced at its place is still reported.
  const gone = [B(0, ['Today'], [[0, 0, 100, 20]]), B(300, ['Today', 'Your streak'], [[0, 0, 100, 20], [0, 40, 100, 60]]), B(900, ['Today'], [[0, 0, 100, 20]])];
  assert.equal(analyseFlicker(gone, { kind: 'load' }).length, 1);
});

test('L3: strings that appear and disappear together are one issue', () => {
  const issues = analyseFlicker([T(0, 'Feed'), T(300, 'Feed', 'You have 2 new matches', 'Kim and Alex want to run with you'), T(800, 'Feed')], { kind: 'load' });
  assert.equal(issues.length, 1);
  assert.match(issues[0].observed, /"You have 2 new matches", "Kim and Alex want to run with you" appeared for 500 ms/);
});

test('content check: text that differs between light and dark mode in every pair is reported once', () => {
  const sc = (state, ...visibleText) => ({ screen: '/friends', path: '/friends', state, visibleText });
  const screens = [];
  for (const vp of ['small', 'large']) for (const tx of ['default-text', 'large-text']) {
    screens.push(sc(`light/${vp}/${tx}`, 'Friends', "Priya's friends", 'Kim Lee'), sc(`dark/${vp}/${tx}`, 'Friends', "Sam's friends", 'Kim Lee'));
  }
  const issues = contentByScheme(screens);
  assert.equal(issues.length, 1);
  assert.match(issues[0].observed, /In dark mode this screen shows "Sam's friends" where light mode shows "Priya's friends"/);
  // A difference in only some pairs (random or timed content) is not reported, nor is text about the theme.
  screens[1] = sc('dark/small/default-text', 'Friends', "Priya's friends", 'Kim Lee');
  assert.deepEqual(contentByScheme(screens), []);
  assert.deepEqual(contentByScheme([sc('light/small/default-text', 'Switch to dark mode'), sc('dark/small/default-text', 'Switch to light mode')]), []);
  // A number counts when every pair shows the same difference, not when it differs from screen to screen.
  const priced = (light, dark) => ['small', 'large'].flatMap((vp, i) => [sc(`light/${vp}/default-text`, light(i)), sc(`dark/${vp}/default-text`, dark(i))]);
  assert.match(contentByScheme(priced(() => '£32 a session', () => '£38 a session'))[0].observed, /shows "£38 a session" where light mode shows "£32 a session"/);
  assert.deepEqual(contentByScheme(priced((i) => `Updated 10:0${i}`, (i) => `Updated 10:0${i + 5}`)), []);
  // A countdown caught either side of the hour mark is timing, not different content.
  assert.deepEqual(contentByScheme([sc('light/small/default-text', '59:59 left'), sc('dark/small/default-text', '1:00:00 left')]), []);
});

// ---- round 4 ----
test('L6: a status line the screen keeps cycling through by itself is not a revert after an action', () => {
  // Before the action the screen already showed both values; after it, the cycle goes on.
  const entries = [T(0, 'Running club', 'Sam is typing…'), T(100, 'Running club', 'Sam, Priya, Jonas, you'), T(1300, 'Running club', 'Sam is typing…')];
  const prior = new Set(['Running club', 'Sam is typing…', 'Sam, Priya, Jonas, you']);
  assert.deepEqual(analyseFlicker(entries, { kind: 'action', end: 1500, prior }), []);
  // Without that history the same window is a revert (a new value that was undone).
  const issues = analyseFlicker(entries, { kind: 'action', end: 1500, prior: new Set(['Running club', 'Sam is typing…']) });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'revert');
});

test('L6: an idle window (an expect or wait not following an action on this page) never reports a revert', () => {
  const entries = [T(0, 'Saved: 07700 900456'), T(100, 'Saved: 07700 900123'), T(1300, 'Saved: 07700 900456')];
  assert.equal(analyseFlicker(entries, { kind: 'action', end: 1500 })[0].kind, 'revert');
  assert.deepEqual(analyseFlicker(entries, { kind: 'idle', end: 1500 }), []);
  // A brief swap is still a flicker when idle.
  const brief = [T(0, 'Balance £1,204.50'), T(100, 'Balance £1,240.50'), T(400, 'Balance £1,204.50')];
  assert.equal(analyseFlicker(brief, { kind: 'idle', end: 1500 })[0].kind, 'flicker');
});

// ---- round 5 ----
test('L1: text whose block is entirely off the screen (virtualised rows below the fold) is not flicker', () => {
  const E = (t, texts, boxes) => ({ t, texts, boxes, vw: 375, vh: 667 });
  const below = [E(0, ['Listings'], [[16, 10, 200, 24]]), E(100, ['Listings', 'Item 40'], [[16, 10, 200, 24], [16, 1200, 340, 52]]), E(200, ['Listings'], [[16, 10, 200, 24]])];
  assert.deepEqual(analyseFlicker(below, { kind: 'load' }), []);
  const shown = [E(0, ['Listings'], [[16, 10, 200, 24]]), E(100, ['Listings', 'Item 40'], [[16, 10, 200, 24], [16, 200, 340, 52]]), E(200, ['Listings'], [[16, 10, 200, 24]])];
  assert.equal(analyseFlicker(shown, { kind: 'load' }).length, 1);
});

test('a swap seen as A→B→A or as B→A→B has the same key, so replaying a periodic flicker confirms it', () => {
  const ab = analyseFlicker([T(0, '5 unread'), T(100, '4 unread'), T(325, '5 unread')], { kind: 'load' });
  const ba = analyseFlicker([T(0, '4 unread'), T(100, '5 unread'), T(325, '4 unread')], { kind: 'load' });
  assert.equal(ab[0].key, ba[0].key);
});

test('each note names the element, where its text was on the screen and when; times count from the action', () => {
  const E = (t, text, box) => ({ t, texts: [text], boxes: [box], vw: 375, vh: 667 });
  const entries = [E(1000, '12 going', [16, 100, 80, 20]), E(5040, '13 going', [16, 100, 90, 20]), E(5940, '12 going', [16, 100, 80, 20])];
  const [n] = analyseFlicker(entries, { kind: 'action', start: 5000, end: 7000, where: { '12 going': '#rsvp', '13 going': '#rsvp' } });
  assert.equal(n.kind, 'revert');
  assert.equal(n.selector, '#rsvp');
  assert.deepEqual(n.rect, { x: 16, y: 100, w: 90, h: 20 });
  assert.deepEqual(n.span, [5040, 5940]);
  assert.deepEqual(n.sequence.map((s) => s.ms), [0, 40, 940]);
});

test('an empty state shown as fact before the data is a flicker, although new text replaces it in place', () => {
  const box = [[16, 100, 300, 20]];
  const B = (t, text, url = '/inbox') => ({ t, texts: [text], boxes: box, vw: 375, vh: 667, url });
  const flash = (a, b, opts = {}) => analyseFlicker([B(0, a), B(opts.ms ?? 380, b)], { kind: 'load', end: 2000, ...opts });
  for (const t of ['No messages yet', 'Nothing due back', 'You have no walks planned', 'Your basket is empty']) {
    const notes = flash(t, 'Hedge trimmer due Friday');
    assert.equal(notes.length, 1, t);
    assert.equal(notes[0].kind, 'flicker');
    assert.equal(notes[0].observed, `"${t}" appeared for 380 ms and then disappeared while the screen loaded.`);
  }
  // A placeholder that says it is one, a heading, a number of a house: filled in, as before.
  for (const t of ['Fetching the log', 'Your messages', 'No. 12 Mill Lane']) assert.deepEqual(flash(t, 'Fog lifted at nine'), [], t);
  // Too short to read, too long to be a flash, or still there at the end.
  assert.deepEqual(flash('No messages yet', 'Rota for March', { ms: 60 }), []);
  assert.deepEqual(flash('No messages yet', 'Rota for March', { ms: 1500 }), []);
  assert.deepEqual(analyseFlicker([B(0, 'Inbox'), B(300, 'No messages yet')], { kind: 'load', end: 2000 }), []);
  // Left over from the screen before, for a moment after the path changed.
  const moved = [B(0, 'Home'), B(100, 'No messages yet'), B(3000, 'No messages yet', '/rota'), B(3200, 'Rota for March', '/rota')];
  assert.deepEqual(analyseFlicker(moved, { kind: 'action', end: 5000 }), []);
  // After an action, what was already there before it is not a flash.
  assert.deepEqual(flash('No berth booked', 'Berth 7 booked', { kind: 'action' }), []);
});
