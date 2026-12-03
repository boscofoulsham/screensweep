import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyseFlicker, windowEntries, screenIdentity, compileIgnore, normDigits } from '../src/timeline.js';

const T = (t, ...texts) => ({ t, texts });
const ignore = compileIgnore(['^(Loading|Saving)\\b']);

test('A→B→A on load is a flicker, with both states named', () => {
  const issues = analyseFlicker([T(0), T(10, 'Friends', 'You + Sam'), T(300, 'Friends', 'Invite Sam'), T(650, 'Friends', 'You + Sam')], { kind: 'load' });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'high');
  assert.match(issues[0].message, /"You \+ Sam" was replaced by "Invite Sam" for 350 ms, then came back/);
  assert.deepEqual(issues[0].states, { a: ['You + Sam'], b: ['Invite Sam'] });
});

test('numbers that bounce back count as flicker (raw digits are compared)', () => {
  const issues = analyseFlicker([T(0, '3 friends'), T(300, '0 friends'), T(600, '3 friends')], { kind: 'load' });
  assert.equal(issues.filter((i) => i.key.startsWith('flicker|')).length, 1);
});

test('appears then disappears is reported, unless it lasted longer than maxFlashMs', () => {
  const states = [T(0, 'Today'), T(300, 'Today', 'Your streak: 5 days'), T(900, 'Today')];
  const issues = analyseFlicker(states, { kind: 'load', maxFlashMs: 1000 });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'medium');
  assert.match(issues[0].message, /appeared for 600 ms and then disappeared/);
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
  assert.equal(normDigits('v1.2'), 'v#.#');
});

test('after an action, the old value coming back for good is a revert, phrased the right way round', () => {
  // Tap "Set vegetarian": the diet changes, then a stale update puts the old value back (any duration).
  const states = [T(0, 'Diet: Omnivore', 'Set vegetarian'), T(10, 'Diet: Vegetarian', 'Set vegetarian'), T(1200, 'Diet: Omnivore', 'Set vegetarian')];
  const issues = analyseFlicker(states, { kind: 'action', maxFlashMs: 1000, feedback: ['Set vegetarian'] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].check, 'revert');
  assert.match(issues[0].message, /showed "Diet: Vegetarian" for 1190 ms, then went back to "Diet: Omnivore" \(what it showed before\)/);
  assert.match(issues[0].fix, /source of truth/);
});

test('one event is reported once, not as both A→B→A and B→A→B', () => {
  // Join → Member (the action) → Join (glitch) → Member.
  const states = [T(0, 'Join group'), T(10, 'You are a member'), T(400, 'Join group'), T(700, 'You are a member')];
  const issues = analyseFlicker(states, { kind: 'action', maxFlashMs: 1000 });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /"You are a member" was replaced by "Join group" for 300 ms, then came back/);
});
