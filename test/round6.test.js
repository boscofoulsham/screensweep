// Regressions from the round 6 independent review (fixtures in test/fixtures/round6, invented content).
// H1: a library-style bottom sheet resting at its peek snap point is not "cut off"; a stuck one still is.
// H2: a control completely covered by a misplaced button is reported, however the button is placed.
// H3: text that never comes on screen (a toast parked below it) does not pass an expect.
// H4: content slid under a sticky header inside a scroll view is reported.
// H5: a flow screen whose layout moved but whose text did not (a keyboard offset) is checked.
// L1: a pull-to-refresh hint above a scroll view is intended. L2: a negative side margin is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round6');
const ALL = 8;

let report;
async function sweepFixtures() {
  if (report) return report;
  const r = await runCli(['run', '--config', path.join(DIR, 'round6.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round6)), '--out', tmpDir(), '--json', '--fail-on', 'none']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');
const on = (r, screen) => r.issues.filter((i) => i.screen === screen);
const aboveLow = (list) => list.filter((i) => i.severity !== 'low');

test('H1: a peeking bottom sheet (library shape, or a plain translated panel) is not high; a panel stuck below the screen is', async () => {
  const r = await sweepFixtures();
  // The library-shaped sheet carries drag signs (a pan surface, "Bottom Sheet" labels), so it is not even the
  // low "peeking sheet" note (round 7 review, L6: this fails when dragHint() never fires).
  assert.equal(lines(on(r, '/sheet-peek').filter((i) => i.check === 'cutoff')), '');
  assert.equal(lines(aboveLow(on(r, '/sheet-peek-plain'))), '');
  const low = on(r, '/sheet-low');
  assert.ok(low.length >= 4, lines(on(r, '/sheet-low'))); // with large text at least; it fits a little better without
  assert.ok(low.every((i) => i.severity === 'high' && i.check === 'cutoff' && /below the bottom of the \d+px-high screen, inside `div\[aria-label="Your order"\]`/.test(i.message)), lines(low));
  // A dialog-like panel keeps its place: the fix limits its height rather than re-anchoring it.
  assert.match(low[0].fix, /maxHeight/);
  assert.doesNotMatch(low[0].fix, /anchor it to the bottom/);
});

test('H2: a Help button placed with top over a switch and over a button is a high covered control; placed right, nothing', async () => {
  const r = await sweepFixtures();
  for (const [screen, name] of [['/covered-switch', 'Location'], ['/covered-button', 'Edit']]) {
    const list = on(r, screen).filter((i) => i.check === 'overlap');
    assert.equal(list.length, ALL, `${screen}\n${lines(on(r, screen))}`);
    assert.ok(list.every((i) => i.severity === 'high' && new RegExp(`^"${name}" is completely covered by "Help"`).test(i.message)), lines(list));
  }
  assert.equal(lines(aboveLow(on(r, '/covered-ok'))), '');
});

test('H3: a toast that stays parked below the screen fails both a transient and a plain expect; one that slides in passes', async () => {
  const r = await sweepFixtures();
  for (const f of ['toast off screen', 'toast off screen, plain expect']) {
    const [i, ...rest] = on(r, `flow:${f}`);
    assert.equal(rest.length, 0, lines(on(r, `flow:${f}`)));
    assert.equal(i.severity, 'high');
    assert.match(i.message, /expected "Invite code copied" to be visible, but it never appeared/);
  }
  // The plain expect runs while the toast is still in the page, so it can say where it is.
  assert.match(on(r, 'flow:toast off screen, plain expect')[0].message, /it is in the page but not on the screen/);
  assert.equal(lines(on(r, 'flow:toast on screen')), '');
});

test('H4: a story slid under the sticky header of a scroll view is reported, naming the negative margin; without it, nothing', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/news');
  assert.equal(list.length, ALL, lines(list));
  assert.ok(list.every((i) => i.check === 'cutoff' && i.severity === 'medium' && /"Allotment society opens its waiting list" is hidden under the sticky header .*"Top stories"/.test(i.message)), lines(list));
  assert.match(list[0].fix, /^Remove the negative top margin \(marginTop: -48px\)/);
  assert.equal(lines(on(r, '/news-ok')), '');
});

test('H5: after typing, a form lifted by a keyboard offset (same text, moved layout) is checked as a new flow screen', async () => {
  const r = await sweepFixtures();
  const list = on(r, 'flow:keyboard offset step 2');
  assert.equal(list.length, 1, lines(r.issues.filter((i) => i.screen.startsWith('flow:keyboard'))));
  assert.match(list[0].message, /"Create account" \(and \d+ more items?\) starts \d+px above the top of the scroll view/);
  assert.match(list[0].fix, /translateY\(-200px\)/);
  assert.ok(r.screens.some((s) => s.screen === 'flow:keyboard offset step 2'));
  // The route itself, before typing, is fine.
  assert.equal(lines(on(r, '/signup')), '');
});

test('L1: a pull-to-refresh hint lifted above its scroll view is intended; L2: a negative left margin is named in the fix', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/refresh')), '');
  const w = on(r, '/wallet');
  assert.equal(w.length, ALL, lines(w));
  assert.match(w[0].fix, /^Remove the negative left margin \(marginLeft: -44px\)/);
});

// ---- The round 6 reviewer's apps (test/fixtures/review6; street names replaced with invented ones) ----
const REVIEW6 = path.join(ROOT, 'test', 'fixtures', 'review6');
async function sweepApp(name, offset, args = []) {
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round6 + offset)), '--out', tmpDir(), '--json', ...args], { cwd: path.join(REVIEW6, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

test('reviewer probe pages: covered switch, button and field (H2), off-screen toasts (H3), same-text keyboard offset (H5)', async () => {
  const cov = await sweepApp('probe', 1, ['--routes', '/switch,/button,/input', '--states', 'light/small/default-text']);
  for (const p of ['/switch', '/button', '/input']) assert.ok(cov.report.issues.some((i) => i.path === p && i.severity === 'high' && /is completely covered by "Help"/.test(i.message)), `${p}\n${lines(cov.report.issues)}`);
  const toast = await sweepApp('probe', 2, ['--config', 'toast.config.json', '--states', 'light/small/default-text']);
  assert.equal(toast.report.issues.filter((i) => i.check === 'flow' && i.severity === 'high').length, 4, lines(toast.report.issues));
  const sign = await sweepApp('probe', 3, ['--config', 'signup.config.json', '--states', 'light/small/default-text']);
  assert.ok(sign.report.issues.some((i) => i.screen === 'flow:same text step 2' && /above the top of the scroll view/.test(i.message)), lines(sign.report.issues));
});

test('L1: the round 6 hopper app (peeking sheet, pull-to-refresh hint, 5 flows): nothing above low', async () => {
  const { report: rep } = await sweepApp('hopper', 4);
  assert.equal(rep.flows.length, 5);
  assert.equal(lines(aboveLow(rep.issues)), '');
});

test("round 6 reviewer's 16 planted bugs: all found, P3, P10, P11 and P12 included; the fixed copy has nothing above low", async () => {
  const { code, report: rep } = await sweepApp('bugs6', 5);
  assert.equal(code, 1);
  const by = new Map();
  for (const i of rep.issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!by.has(k)) by.set(k, { ...i, states: [] });
    by.get(k).states.push(i.state);
  }
  const all = [...by.values()];
  const list = all.map((i) => `[${i.severity}] ${i.screen} ${i.check}: ${i.message} [${i.states.join(' ')}]`).join('\n');
  const find = (screen, check, re) => all.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const need = (x, why) => assert.ok(x, `${why}\n${list}`);
  need(find('/pill', 'overflow', /"Add to basket" is cut off horizontally/), 'P1 clipped pill');
  need(find('/product', 'overflow', /"Thermoregulating throw" is cut off horizontally/), 'P2 clipped title');
  need(find('/settings', 'overlap', /"Location" is completely covered by "Help"/), 'P3 covered switch');
  need(find('/checkout', 'cutoff', /"Place order" .*below the bottom/), 'P4 order sheet off the bottom');
  const p5 = find('/terms', 'cutoff', /below the bottom/);
  need(p5, 'P5 dialog off the bottom');
  assert.doesNotMatch(p5.fix, /anchor it to the bottom/);
  need(find('flow:filter', 'flow', /changed nothing on the screen/), 'P6 dead Apply');
  need(find('flow:rename', 'revert', /Juno Petrakis/), 'P7 reload reverts');
  need(find('/basket', 'flicker', /Your basket is empty/), 'P8 empty-basket flash');
  need(find('flow:orders tab', 'dead-loop', /redirect loop/), 'P9 redirect loop');
  need(find('flow:share code', 'flow', /expected "Invite code copied" to be visible, but it never appeared/), 'P10 toast never on screen');
  need(find('/news', 'cutoff', /hidden under the sticky header/), 'P11 story under the sticky header');
  need(all.find((i) => i.screen.startsWith('flow:signup step') && /above the top of the scroll view/.test(i.message)), 'P12 keyboard offset after typing');
  need(find('/places', 'overflow', /cut off vertically/), 'P13 tab labels clipped with large text');
  need(find('/', 'flicker', /Free delivery this weekend/), 'P14 promo flash');
  const p15 = find('/wallet', 'overflow', /past the left edge/);
  need(p15, 'P15 balance past the left edge');
  assert.match(p15.fix, /negative left margin \(marginLeft: -44px\)/);
  need(find('flow:start route', 'flow', /"Start navigation" is covered/), 'P16 snackbar over Start');

  const fixed = await sweepApp('bugs6-fixed', 6);
  assert.equal(lines(aboveLow(fixed.report.issues)), '');
  assert.equal(fixed.code, 0);
});
