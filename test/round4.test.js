// Regressions from the round 4 independent review (fixtures in test/fixtures/round4, invented content).
// H1: a positioned control floating over a scroll container (the React Native FAB) is only reported for
//     content that no scroll position brings clear of it; a genuinely covering control still is.
// L1: swipe-to-reveal actions hidden behind an opaque row below the fold are covered, not overlapping.
// L2-L4: fix wording for a visible banner, a dead button and a negative margin.
// L5: one repeated tap-target style is one issue. L6: timing windows do not grow on a slow machine.
// L7: elements are named by testID, aria-label or their text, not only by an anonymous selector chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';
import { Sweep } from '../src/sweep.js';
import { defaults, normaliseFlow } from '../src/config.js';
import { buildStates } from '../src/states.js';
import { serveStatic } from '../src/server.js';
import { WebDriver } from '../src/drivers/web.js';
import { sleep } from '../src/util.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round4');

let report;
async function sweepFixtures() {
  if (report) return report;
  const r = await runCli(['run', '--config', path.join(DIR, 'round4.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round4)), '--out', tmpDir(), '--json', '--fail-on', 'none']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');
const on = (r, screen) => r.issues.filter((i) => i.screen === screen);
const ALL = 8;

test('H1: a React Native FAB (absolute, over an inner scrolling list with bottom padding) is not an overlap, with or without z-index', async () => {
  const r = await sweepFixtures();
  assert.equal(r.states.length, ALL);
  for (const screen of ['/fab', '/fab-z']) assert.equal(lines(on(r, screen)), '', screen);
});

test('H1 planted: a FAB over a list without bottom padding still covers the last row at the end of the scroll (high)', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/fab-nopad');
  const high = list.filter((i) => i.severity === 'high');
  assert.equal(new Set(high.map((i) => i.state)).size, ALL, lines(list));
  assert.ok(high.every((i) => i.check === 'overlap' && /"Youth football Notice 24.*" is under the floating "New notice" .* even with its list scrolled to the end/.test(i.message)), lines(high));
  assert.match(high[0].fix, /`button\[aria-label="New notice"\]` floats over the scrolling container .* add bottom padding of at least 72px/);
  // Rows the FAB covers before scrolling, which scroll clear of it, are not reported.
  assert.ok(!list.some((i) => /Notice [1-9]:|Notice 1[0-9]:/.test(i.message)), lines(list));
});

test('H1 planted: a control floating at the top of a list with no top padding, and one over a view that does not scroll', async () => {
  const r = await sweepFixtures();
  const top = on(r, '/fab-top').filter((i) => i.severity === 'high');
  assert.equal(new Set(top.map((i) => i.state)).size, ALL, lines(on(r, '/fab-top')));
  assert.match(top[0].fix, /add top padding of at least 56px/);
  const stat = on(r, '/fab-static').filter((i) => i.severity === 'high');
  assert.equal(new Set(stat.map((i) => i.state)).size, ALL, lines(on(r, '/fab-static')));
  assert.match(stat[0].message, /"Daily" and "Save settings" overlap/);
  assert.match(stat[0].fix, /Stop the button "Daily" .* and the button "Save settings"/);
});

test('L1: swipe-to-reveal actions behind opaque rows are covered everywhere, below the fold too', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/swipe')), '');
});

test('L1 planted: two controls overlapping below the fold are still reported', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/below');
  assert.equal(list.length, ALL, lines(list));
  assert.ok(list.every((i) => i.severity === 'high' && /"Edit list" and "Remove list" overlap/.test(i.message)), lines(list));
});

test('L2: a visible banner over a button: the fix says move it or let the user dismiss it, not pointerEvents', async () => {
  const r = await sweepFixtures();
  const [i, ...rest] = on(r, 'flow:confirm under banner');
  assert.equal(rest.length, 0, lines(on(r, 'flow:confirm under banner')));
  assert.match(i.message, /"Confirm booking" is covered: <div role="region" class="banner" aria-label="Cookies"> lies on top of it and takes the tap; it is visible/);
  assert.match(i.fix, /move it, or reserve space for it .* or let the user dismiss it first/);
  assert.doesNotMatch(i.fix, /pointerEvents/);
});

test('L3: a dead button: the failed expect says the tap changed nothing and points at the handler', async () => {
  const r = await sweepFixtures();
  const [i, ...rest] = on(r, 'flow:promo');
  assert.equal(rest.length, 0, lines(on(r, 'flow:promo')));
  assert.equal(i.severity, 'high');
  assert.match(i.message, /Tapping "Apply code" at flow "promo" step 3 changed nothing on the screen/);
  assert.match(i.fix, /^Tapping "Apply code" changed nothing, so its handler probably never ran/);
  // A tap that did something (navigated) is not called dead.
  assert.equal(lines(on(r, 'flow:open notice')), '');
});

test('L4: a title pulled under the fixed header by a negative margin: the fix names the margin', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/trip');
  assert.equal(list.length, ALL, lines(list));
  assert.match(list[0].fix, /^Remove the negative top margin \(marginTop: -44px\) on `main`: it pulls "Trip summary" up under/);
});

test('L5: 30 seats with one style are one low tap-target issue per state, with the count', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/seats');
  assert.equal(list.length, ALL, lines(list));
  for (const i of list) {
    assert.equal(i.severity, 'low');
    assert.match(i.message, /^30 tap targets with the same style \("Seat 1A", "Seat 1B", "Seat 1C", …\) are 40×40px/);
    assert.equal(i.selector, 'div.seatrow > button.seat');
    assert.match(i.fix, /one change fixes all 30/);
  }
});

test('L7: React Native Web-style anonymous markup: the fix names the aria-label and the text of each element', async () => {
  const r = await sweepFixtures();
  const i = on(r, '/rnw').find((x) => /"Events 3" and "Invite a friend"/.test(x.message));
  assert.ok(i, lines(on(r, '/rnw')));
  assert.match(i.fix, /^Stop the button "Events 3" \(`#root > div > div:nth-of-type\(1\) > div:nth-of-type\(2\)`\) and `div\[aria-label="Invite a friend"\]` covering each other/);
});

// L6: on a slow, busy machine every step takes longer and the timeline is read late. Simulated here, the
// same way every run: settling takes a second longer and every timeline read comes 2.5 s late. The chat's
// header changes by itself every 1.2 s ("Sam is typing…"); that is not a revert or a flicker.
class SlowDriver extends WebDriver {
  async settle(page, opts) {
    const r = await super.settle(page, opts);
    await sleep(1000);
    return r;
  }
  async timeline(page) {
    await sleep(2500);
    return super.timeline(page);
  }
}
test('L6: the round 3 chat fixture on a (simulated) slow machine: no revert or flicker from its cycling status line', async () => {
  const server = await serveStatic(path.join(ROOT, 'test', 'fixtures', 'review3', 'chat'), { port: await port(PORTS.round4 + 1) });
  const config = defaults();
  config.checks['visual-diff'] = false;
  config.flows = [
    { name: 'open chat', steps: [{ goto: '/' }, { tap: 'Mum', navigates: true }, { expect: 'Running club' }, { type: { target: 'Message', text: 'On my way, 5 minutes' } }, { tap: { label: 'Send' } }, { expect: 'Running club' }, { tap: { label: 'Back' }, navigates: true }, { expect: 'Chats' }] },
  ].map((f, i) => normaliseFlow(f, i));
  const driver = new SlowDriver(await WebDriver.launch(config).then((d) => d.browser), config);
  try {
    const sweep = new Sweep({ config, driver, baseUrl: server.url, routes: ['/chat'], states: buildStates({ filter: ['light/small/default-text'] }), outDir: tmpDir() });
    const res = await sweep.run();
    const timing = res.issues.filter((i) => ['revert', 'flicker', 'dead-loop', 'flow'].includes(i.check));
    assert.equal(lines(timing), '');
  } finally {
    await driver.close();
    await server.close();
  }
});

test('L2: tapError: the fix depends on whether what covers the button is visible, invisible or unknown', async () => {
  const { tapError } = await import('../src/sweep.js');
  const err = new Error('locator.tap: Timeout 3000ms exceeded.');
  const visible = tapError(err, { text: 'Pay' }, { coveredBy: { html: '<div class="banner">', invisible: false, fixed: true, fullScreen: false } });
  assert.match(visible.fix('/pay'), /^<div class="banner"> is showing on top of "Pay" on \/pay and catches the tap\. Keep it from covering "Pay": move it/);
  assert.doesNotMatch(visible.fix('/pay'), /pointerEvents/);
  const veil = tapError(err, { text: 'Pay' }, { coveredBy: { html: '<div id="veil">', invisible: true, fixed: true, fullScreen: true } });
  assert.match(veil.fix('/pay'), /Remove that element when it is not showing anything, or give it pointerEvents: 'none'/);
  const unknown = tapError(new Error('locator.tap: Timeout\n  - <div class="sheet"></div> intercepts pointer events'), { text: 'Pay' }, null);
  assert.match(unknown.fix('/pay'), /If it is meant to be visible .* move it .*; if it is a leftover invisible overlay, remove it/);
});

// ---- The round 4 reviewer's apps (test/fixtures/review4, kept as they wrote them, with their configs) ----
const REVIEW4 = path.join(ROOT, 'test', 'fixtures', 'review4');
async function sweepApp(name, offset) {
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round4 + offset)), '--out', tmpDir(), '--json'], { cwd: path.join(REVIEW4, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

test('L1: the round 4 bank app (swipe-to-reveal rows, sticky date headers, 5 flows): nothing above low in all 8 states', async () => {
  const { code, report: rep } = await sweepApp('bank', 2);
  assert.equal(rep.states.length, ALL);
  assert.equal(rep.flows.length, 5);
  assert.equal(lines(rep.issues.filter((i) => i.severity !== 'low')), '');
  assert.equal(code, 0);
});

test("round 4 reviewer's 12 planted bugs: all found, with the banner, dead-button and negative-margin fixes pointing at the cause; the fixed copy has nothing", async () => {
  const { code, report: rep } = await sweepApp('bugs4', 3);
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
  need(find('flow:save phone', 'revert', /07700 900123/), '1 stale refetch puts the old number back');
  need(find('/', 'flicker', /"£1,204\.50" was replaced by "£1,240\.50"/), '2 balance flicks on load');
  need(find('/', 'content', /shows "Hi, Jordan" where light mode shows "Hi, Priya"/), '3 mock name in dark mode');
  need(find('flow:vote', 'flow', /testID "vote-tick" not visible/), '4 tick before voting');
  const ov = find('/stats', 'overlap', /"£1,204\.50" and "Spent this month" overlap/);
  need(ov && ov.states.length === 2 && ov.states.every((s) => s.endsWith('/small/large-text')), '5 overlap with large text on small phones');
  const inv = find('/statement', 'contrast', /1\.00:1/);
  need(inv && inv.severity === 'high' && inv.states.every((s) => s.startsWith('dark/')), '6 invisible text in dark mode');
  const banner = find('flow:checkout', 'flow', /"Confirm booking" is covered: <div role="region" class="banner" aria-label="Cookies">/);
  need(banner, '7 button under a visible cookie banner');
  assert.match(banner.fix, /move it, or reserve space for it .* or let the user dismiss it first/);
  assert.doesNotMatch(banner.fix, /pointerEvents/);
  need(find('flow:add card', 'dead-loop', /back on the same screen/), '8 add card loop');
  need(find('/offers', 'flicker', /3 new offers for you/), '9 offers wiped by a second fetch');
  const trip = find('/trip', 'cutoff', /"Trip summary" is hidden under the header/);
  need(trip && trip.states.length === ALL, '10 title under the header');
  assert.match(trip.fix, /^Remove the negative top margin \(marginTop: -44px\) on `#root > main`/);
  need(find('/plans', 'overflow', /"£1,249\.00 \/ year" is cut off horizontally/), '11 clipped price pill');
  need(find('/checkout', 'cutoff', /"Confirm booking" .*hidden under the bar pinned to the bottom/), '7 (route): under the banner');
  const promo = find('flow:promo', 'flow', /expected "WINTER10 applied: 10% off" to be visible/);
  need(promo, '12 dead Apply code button');
  assert.match(promo.message, /Tapping "Apply code" at flow "promo" step 3 changed nothing on the screen/);
  assert.match(promo.fix, /handler probably never ran/);

  const fixed = await sweepApp('bugs4-fixed', 4);
  assert.equal(lines(fixed.report.issues), '');
  assert.equal(fixed.code, 0);
});

// Opt-in: the round 4 reviewer's Expo Router app (Drawer with Tabs, a FlatList feed with an absolutely positioned
// floating "New post" button, a modal route, RN Switches and Modal), built with `expo export --platform web`.
const EXPO_CLUB = process.env.SCREENSWEEP_REVIEW_EXPO_CLUB;
test('H1 (opt-in): Expo Router club app with a React Native FAB over its FlatList, and 5 flows: nothing above low', { skip: !EXPO_CLUB && 'set SCREENSWEEP_REVIEW_EXPO_CLUB (project folder with dist/ and flows.config.json)' }, async () => {
  const r = await runCli(['run', '--serve', 'dist', '--config', 'flows.config.json', '--port', String(await port(PORTS.round4 + 5)), '--out', tmpDir(), '--json'], { cwd: EXPO_CLUB });
  const rep = JSON.parse(r.stdout);
  assert.equal(lines(rep.issues.filter((i) => i.severity !== 'low')), '');
  assert.equal(rep.flows.length, 5);
  assert.equal(r.code, 0);
});
