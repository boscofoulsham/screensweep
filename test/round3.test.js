// Regressions from the round 3 independent review (fixtures in test/fixtures/round3, invented content).
// H1: a tap must go to the tab button, not to the inert, covered header of an inactive tab screen.
// H2: text the tapped control gains because of the tap ("Following", "Resume", "✓ Correct") counts for an expect.
// Lows: covered-button messages, an opaque box over the letters, gorhom's slider background, badge over a glyph,
// dual-thumb sliders, invisible text, dialog offsets, and which flow screens get checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { runCli, tmpDir, ROOT, PORTS, port, snap } from './helpers.js';
import { Sweep, tapError } from '../src/sweep.js';
import { defaults, normaliseFlow } from '../src/config.js';
import { buildStates } from '../src/states.js';
import { sleep } from '../src/util.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round3');

let report;
async function sweepFixtures() {
  if (report) return report;
  const out = tmpDir();
  const r = await runCli(['run', '--config', path.join(DIR, 'round3.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round3)), '--out', out, '--json', '--states', 'small', '--fail-on', 'none']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');

test('H1: tapping a tab title goes to the tab button, not the inactive screen\'s inert header', async () => {
  const r = await sweepFixtures();
  const flow = r.issues.filter((i) => i.screen === 'flow:switch tabs');
  assert.deepEqual(flow, [], lines(flow));
});

test('H2: a toggle\'s new label and feedback inside the chosen option count; no revert', async () => {
  const r = await sweepFixtures();
  for (const name of ['follow', 'pause', 'answer']) {
    const flow = r.issues.filter((i) => i.screen === `flow:${name}`);
    assert.deepEqual(flow, [], `${name}:\n${lines(flow)}`);
  }
});

test('H2: an expect met only by the tapped control\'s own earlier label is a low note, not a failure', async () => {
  const r = await sweepFixtures();
  const flow = r.issues.filter((i) => i.screen === 'flow:own label');
  assert.equal(flow.length, 1, lines(flow));
  assert.equal(flow[0].severity, 'low');
  assert.equal(flow[0].check, 'flow');
  assert.match(flow[0].message, /cannot be checked: "vegetarian" only shows on the control tapped/);
  assert.match(flow[0].fix, /"role": "button", "name": "Set vegetarian"/);
});

test('H1: a target that exists only in an inactive (inert) screen is not tapped, and the message says why', async () => {
  const r = await sweepFixtures();
  const flow = r.issues.filter((i) => i.screen === 'flow:hidden only');
  assert.equal(flow.length, 1, lines(flow));
  assert.match(flow[0].message, /could not find "Nothing new this week" to tap \(the only matches are inside inert, aria-hidden or hidden content/);
});

test('L5: a tap blocked by an invisible overlay names the overlay, and the fix points at it', async () => {
  const r = await sweepFixtures();
  const [i] = r.issues.filter((x) => x.screen === 'flow:covered button');
  assert.ok(i, lines(r.issues));
  assert.equal(i.severity, 'high');
  assert.match(i.message, /"Show 12 results" is covered: <div id="hint" class="hintveil"> lies on top of it .*fully transparent/);
  assert.doesNotMatch(i.message, /\.\./);
  assert.match(i.fix, /<div id="hint" class="hintveil"> catches the tap.*pointerEvents: 'none'/);
});

test('L1-L4, L6: layers page: pill over the title found; sheet background, badge over glyph and slider track are not issues', async () => {
  const r = await sweepFixtures();
  const layers = r.issues.filter((i) => i.screen === '/layers');
  assert.ok(!layers.some((i) => /Bottom Sheet/.test(i.message)), 'L1');
  assert.ok(!layers.some((i) => /"3" and "≡"/.test(i.message)), 'L2');
  const sliders = layers.filter((i) => i.check === 'tap-target' && /price/.test(i.message));
  assert.ok(sliders.length && sliders.every((i) => i.severity === 'low' && /its thumb/.test(i.message)), `L3\n${lines(sliders)}`);
  const pill = layers.filter((i) => i.check === 'overlap' && /"£84" is drawn over part of "Weatherproof hiking jacket/.test(i.message));
  assert.ok(pill.some((i) => i.state.endsWith('/default-text')), `L4\n${lines(layers)}`);
  const dark = layers.filter((i) => i.check === 'contrast' && /Delivery is free/.test(i.message));
  assert.ok(dark.length && dark.every((i) => i.severity === 'high' && i.state.startsWith('dark/')), `L6\n${lines(dark)}`);
  assert.deepEqual(
    layers.filter((i) => i.severity !== 'low' && !pill.includes(i) && !dark.includes(i)).map((i) => i.message),
    [],
  );
});

test('L5: a dialog centred on a point 30% down gets a fix naming its offset', async () => {
  const r = await sweepFixtures();
  const [i] = r.issues.filter((x) => x.screen === '/dialog' && x.check === 'cutoff');
  assert.ok(i, lines(r.issues));
  assert.match(i.fix, /The dialog `#rate` .* top: 200px \(30% of the screen height\) with a vertical transform of -\d+px\. It is centred on a point 30% down instead of 50%/);
});

test('tapError: Playwright\'s "intercepts pointer events" log line is used, and full stops are not doubled', () => {
  const log = 'locator.tap: Timeout 3000ms exceeded.\nCall log:\n  - waiting for getByText(\'Go\')\n  - <div class="veil" id="v"></div> intercepts pointer events\n  - retrying tap action';
  const e = tapError(new Error(log), { text: 'Go' }, null);
  assert.match(e.message, /"Go" is covered: <div class="veil" id="v"> lies on top of it/);
  assert.match(e.fix('/x'), /Something covers "Go" on \/x: <div class="veil" id="v">/);
  const plain = tapError(new Error('locator.tap: Timeout 3000ms exceeded.\nCall log:\n  - waiting'), { text: 'Go' }, null);
  assert.equal(plain.message, 'locator.tap: Timeout 3000ms exceeded');
  assert.equal(plain.fix, undefined);
  const ours = tapError(new Error('locator.tap: Timeout'), { text: 'Go' }, { coveredBy: { html: '<div id="x">', invisible: false, fixed: false, fullScreen: false } });
  assert.match(ours.message, /covered: <div id="x"> lies on top of it and takes the tap; it is visible$/);
});

// L7: which flow screens get the layout checks must not depend on which job finishes first.
class FakeDriver {
  constructor() {
    this.png = PNG.sync.write(new PNG({ width: 4, height: 4 }));
  }
  async newContext(state) {
    return { state, close: async () => {} };
  }
  async newPage() {
    return { route: '', __ss: { navs: [], events: [] } };
  }
  takeEvents() {
    return [];
  }
  async goto(page, url) {
    const u = new URL(url);
    if (u.searchParams.has('slow')) await sleep(250);
    page.route = u.pathname;
    return 200;
  }
  async settle(page, { since = null } = {}) {
    if (since !== null) await sleep(300); // route visits settle slowly, flows quickly
    return { settled: true, busy: null };
  }
  async now() {
    return Date.now();
  }
  async timeline() {
    return { docId: 'd', log: [] };
  }
  async identityParts(page) {
    return { path: page.route, texts: ['Welcome'], docId: 'd' };
  }
  async snapshot(page) {
    return { ...snap({}), path: page.route };
  }
  async screenshot() {
    return this.png;
  }
}

test('L7: flow screens already checked as a route, or by an earlier flow, are skipped whatever the timing', async () => {
  const config = defaults();
  config.burst.duration = 0;
  config.checks['visual-diff'] = false;
  config.flows = [
    { name: 'home', steps: [{ goto: '/' }] },
    { name: 'slow first', steps: [{ goto: '/x?slow=1' }] },
    { name: 'fast second', steps: [{ goto: '/x' }] },
  ].map((f, i) => normaliseFlow(f, i));
  const states = buildStates({ filter: ['light/small/default-text'] });
  const sweep = new Sweep({ config, driver: new FakeDriver(), baseUrl: 'http://app', routes: ['/'], states, outDir: tmpDir() });
  const res = await sweep.run();
  // "/" is a route: the flow reaching it adds nothing. "/x" is reported once, under the first flow in the config.
  assert.deepEqual(res.screens.map((s) => s.screen).sort(), ['/', 'flow:slow first step 1']);
});

// ---- The round 3 reviewer's apps (test/fixtures/review3) ----
// shop, fit and chat are the reviewer's clean apps with the three real bugs screensweep found in them fixed
// (marked "FIXED COPY"): white on a light red sale badge and on a light pink button in dark mode, and a
// "Jump to latest" button shown over the last message while already at the bottom.
const REVIEW3 = path.join(ROOT, 'test', 'fixtures', 'review3');
async function sweepApp(name, offset) {
  const out = tmpDir();
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round3 + offset)), '--out', out, '--json'], { cwd: path.join(REVIEW3, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}
const aboveLow = (rep) => rep.issues.filter((i) => i.severity !== 'low');

for (const [name, offset] of [
  ['shop', 1],
  ['fit', 2],
  ['chat', 3],
  ['bugs-fixed', 4],
]) {
  test(`round 3 reviewer app "${name}", with its flows: nothing above low in all 8 states`, async () => {
    const { code, report: rep } = await sweepApp(name, offset);
    assert.equal(rep.states.length, 8);
    assert.ok(rep.flows.length >= 1);
    assert.equal(lines(aboveLow(rep)), '');
    assert.equal(code, 0);
  });
}

test("round 3 reviewer's 12 planted bugs: all found, each with the fix pointing the right way", async () => {
  const { code, report: rep } = await sweepApp('bugs', 5);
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
  const revert = find('flow:save address', 'revert', /"48 Sample Close" appeared after .*tap "Save address"/);
  need(revert && revert.severity === 'high', '1 stale cache puts the old address back');
  assert.match(revert.fix, /stale fetch, cache/);
  // A periodic swap is seen as A→B→A or B→A→B depending on where the window starts; both are the same event.
  const unread = find('/inbox', 'flicker', /"(5|4) unread" was replaced by "(4|5) unread"/);
  need(unread && unread.severity === 'medium', '2 unread count flicks');
  need(find('flow:greeting', 'flow', /expected "Priya" to be visible/), '3 mock name instead of the user');
  need(find('flow:answer quiz', 'flow', /step 2 .*expected "Correct" to be hidden, but it is visible/), '4 tick before answering');
  assert.ok(!all.some((i) => i.screen === 'flow:answer quiz' && i.severity !== 'low' && /step 4/.test(i.message)), 'H2: no second failure after the tap');
  const pill = find('/product', 'overlap', /"£18\.00" is drawn over part of "Merino socks, pack of three"/);
  need(pill && pill.states.every((s) => s.endsWith('/large-text')), '5 price pill over the title with large text');
  assert.match(pill.fix, /reserve space/);
  const dark = find('/summary', 'contrast', /1\.00:1/);
  need(dark && dark.severity === 'high' && dark.states.every((s) => s.startsWith('dark/')), '6 invisible text in dark mode');
  const bar = find('/checkout', 'cutoff', /hidden under the bar pinned to the bottom/);
  need(bar && bar.states.every((s) => s.includes('/small/')), '7 Place order under the promo banner on small phones');
  need(find('flow:onboarding', 'dead-loop', /back on the same screen as .*\(\/setup\/1\)/), '8 onboarding loop');
  need(find('/orders', 'flicker', /appeared for \d+ ms and then disappeared/), '9 orders replaced by the empty state');
  const dlg = find('/rate', 'cutoff', /"How was your run\?" starts \d+px above the top/);
  need(dlg && dlg.states.every((s) => s.includes('/small/')), '10 rating dialog pushed above the screen');
  assert.match(dlg.fix, /The dialog `#dlg` .*34% of the screen height.*instead of 50%/);
  const clip = find('/plans', 'overflow', /"£9\.99\/mo" is cut off horizontally/);
  need(clip && clip.states.every((s) => s.endsWith('/large-text')), '11 clipped yearly price');
  const veil = find('flow:filter', 'flow', /"Show 24 results" is covered: <div id="veil" class="tipveil">/);
  need(veil, '12 invisible leftover overlay');
  assert.match(veil.fix, /pointerEvents: 'none'/);
});

// Opt-in: built Expo Router apps (too heavy to commit).
const EXPO_TABS = process.env.SCREENSWEEP_REVIEW_EXPO_TABS_DIST;
test('H1 (opt-in): Expo SDK 58 tabs template, switching to Tab Two and back with tab-title taps', { skip: !EXPO_TABS && 'set SCREENSWEEP_REVIEW_EXPO_TABS_DIST' }, async () => {
  const cfg = path.join(tmpDir(), 'tabs.json');
  const flows = [{ name: 'switch tabs', steps: [{ goto: '/' }, { tap: 'Tab Two', navigates: true }, { expect: 'Tab Two' }, { tap: 'Tab One', navigates: true }, { expect: 'Tab One' }] }];
  fs.writeFileSync(cfg, JSON.stringify({ routes: ['/'], states: ['light/small/default-text'], flows }));
  const r = await runCli(['run', '--serve', EXPO_TABS, '--config', cfg, '--port', String(await port(PORTS.round3 + 6)), '--out', tmpDir(), '--json']);
  const rep = JSON.parse(r.stdout);
  // The template's own low contrast findings on the new screen are real (WCAG 3.3:1); the flow itself must pass.
  assert.equal(lines(rep.issues.filter((i) => i.severity !== 'low' || ['flow', 'revert', 'dead-loop'].includes(i.check))), '');
  assert.equal(r.code, 0);
});
const EXPO_SHOP = process.env.SCREENSWEEP_REVIEW_EXPO_SHOP;
test('round 3 Expo Router shop (opt-in): tabs, nested stack, bottom sheets and flows, nothing above low', { skip: !EXPO_SHOP && 'set SCREENSWEEP_REVIEW_EXPO_SHOP (project folder with dist/ and flows.config.json)' }, async () => {
  const r = await runCli(['run', '--serve', 'dist', '--config', 'flows.config.json', '--port', String(await port(PORTS.round3 + 7)), '--out', tmpDir(), '--json'], { cwd: EXPO_SHOP });
  const rep = JSON.parse(r.stdout);
  assert.equal(lines(aboveLow(rep)), '');
  assert.equal(rep.flows.length, 3);
  assert.equal(r.code, 0);
});
