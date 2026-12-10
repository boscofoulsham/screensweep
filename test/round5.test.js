// Regressions from the round 5 independent review (fixtures in test/fixtures/round5, invented content).
// H1: a `transient` expect sees accessible toasts (role=status/alert, aria-live), looking back to the action.
// H2: wrapped pre-wrap text in an overflow: hidden card is not "cut off" by its hanging line-break space.
// H3: a control completely under a bar in a view that does not scroll is reported.
// H4: content below the bottom of a panel that runs off the screen and cannot scroll is reported.
// H5: content lifted above the top of an inner scroll view is reported, like the page-level case.
// Lows: chips hidden entirely by a row (L2), a badge over text once (L4), off-screen virtualised rows (L1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'round5');
const ALL = 8;

let report;
async function sweepFixtures() {
  if (report) return report;
  const r = await runCli(['run', '--config', path.join(DIR, 'round5.config.json'), '--serve', DIR, '--port', String(await port(PORTS.round5)), '--out', tmpDir(), '--json', '--fail-on', 'none']);
  assert.equal(r.code, 0, r.stderr);
  report = JSON.parse(r.stdout);
  return report;
}
const lines = (issues) => issues.map((i) => `[${i.severity}] ${i.screen} [${i.state}] ${i.check}: ${i.message}`).join('\n');
const on = (r, screen) => r.issues.filter((i) => i.screen === screen);
const states = (list) => [...new Set(list.map((i) => i.state))].sort();
const SMALL = ['dark/small/default-text', 'dark/small/large-text', 'light/small/default-text', 'light/small/large-text'];

test('H1: a transient expect sees a short toast in role="status", role="alert" and aria-live, also after a wait step', async () => {
  const r = await sweepFixtures();
  for (const f of ['toast status', 'toast alert', 'toast live', 'toast after a wait']) assert.equal(lines(on(r, `flow:${f}`)), '', f);
  // ...but a toast that never showed is still a failure.
  const [i, ...rest] = on(r, 'flow:toast never shown');
  assert.equal(rest.length, 0);
  assert.match(i.message, /expected "Link copied" to be visible, but it never appeared/);
});

test('H2: wrapped pre-wrap text in rounded overflow: hidden cards of 28 widths is not cut off; a clipped word still is (high)', async () => {
  const r = await sweepFixtures();
  assert.equal(lines(on(r, '/cards')), '');
  const clip = on(r, '/clip');
  assert.equal(clip.length, ALL, lines(clip));
  assert.ok(clip.every((i) => i.severity === 'high' && /"Yearly membership with extras" is cut off horizontally/.test(i.message)), lines(clip));
});

test('H3: a field completely under a save bar in a form that does not scroll is high; the scrolling form, stacked screens and a modal are not', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/address');
  assert.deepEqual(states(list), SMALL, lines(list));
  assert.ok(list.every((i) => i.severity === 'high' && /^"Postcode" is completely covered by "Save address" \(\d+×76px\): it cannot be seen or tapped/.test(i.message)), lines(list));
  assert.match(list[0].fix, /bottom padding or a bottom inset of at least 76px/);
  for (const screen of ['/address-ok', '/stack', '/modal']) assert.equal(lines(on(r, screen)), '', screen);
});

test('H4: a sheet placed 30% down that runs off a small phone is high; one anchored to the bottom, or parked below the screen, is not', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/sheet');
  assert.deepEqual(states(list), SMALL, lines(list));
  assert.ok(list.every((i) => i.severity === 'high' && i.check === 'cutoff' && /"Apply filters" \(and \d+ more items?\) is below the bottom of the 667px-high screen, inside `div\[aria-label="Filters"\]`/.test(i.message)), lines(list));
  assert.match(list[0].fix, /give it a maxHeight of what is left below its top .* put its content in a ScrollView/);
  assert.doesNotMatch(list[0].fix, /^Make .* anchor it to the bottom/);
  for (const screen of ['/sheet-ok', '/sheet-closed']) assert.equal(lines(on(r, screen)), '', screen);
});

test('H5: content lifted above the top of an inner scroll view (transform or negative margin) is reported; a reversed chat is not', async () => {
  const r = await sweepFixtures();
  const shift = on(r, '/promo');
  assert.equal(shift.length, ALL, lines(shift));
  assert.match(shift[0].message, /"Enter a promo code" \(and \d+ more items?\) starts \d+px above the top of the scroll view/);
  assert.match(shift[0].fix, /^Remove the vertical transform \(translateY\(-140px\)\)/);
  const neg = on(r, '/promo-margin');
  assert.equal(neg.length, ALL, lines(neg));
  assert.match(neg[0].fix, /^Remove the negative top margin \(marginTop: -90px\)/);
  for (const screen of ['/promo-ok', '/chat-reverse']) assert.equal(lines(on(r, screen)), '', screen);
});

test('L2: chips pushed entirely out of a row that hides its overflow are reported in every state', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/chips');
  assert.equal(list.length, ALL, lines(list));
  assert.ok(list.every((i) => i.severity === 'high' && /is hidden entirely: it is \d+px past the edge of a container that hides its overflow/.test(i.message)), lines(list));
});

test('L4: a badge over the end of a line of text is one issue per state; L1: rows mounted below the fold are not flicker', async () => {
  const r = await sweepFixtures();
  const list = on(r, '/badge');
  assert.equal(list.length, ALL, lines(list));
  assert.equal(lines(on(r, '/virtual')), '');
});

// ---- The round 5 reviewer's apps (test/fixtures/review5, kept as written; place names in parking replaced) ----
const REVIEW5 = path.join(ROOT, 'test', 'fixtures', 'review5');
async function sweepApp(name, offset) {
  const r = await runCli(['run', '--serve', '.', '--port', String(await port(PORTS.round5 + offset)), '--out', tmpDir(), '--json'], { cwd: path.join(REVIEW5, name) });
  assert.ok([0, 1].includes(r.code), r.stderr);
  return { code: r.code, report: JSON.parse(r.stdout) };
}

test('H1/H2: the round 5 parking app (role=status toast, line-clamped card titles, 3 flows): nothing at all', async () => {
  const { code, report: rep } = await sweepApp('parking', 1);
  assert.equal(rep.flows.length, 3);
  assert.equal(lines(rep.issues), '');
  assert.equal(code, 0);
});

test("round 5 reviewer's 15 planted bugs: all found, B5, B12 and B15 included; the fixed copy has nothing above low", async () => {
  const { code, report: rep } = await sweepApp('bugs5', 2);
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
  need(find('/feed', 'overlap', /under the floating "New order" .* even with its list scrolled to the end/), 'B1 FAB without padding');
  const b2 = find('/deals', 'overflow', /"£49" is cut off vertically/);
  need(b2 && b2.states.every((s) => s.endsWith('/large-text')), 'B2 price clipped with large text');
  need(find('/orders', 'flicker', /"No orders yet"/), 'B3 empty state flash');
  need(find('/orders', 'console-error', /unique "key" prop/), 'B4 React key warning');
  const b5 = find('/address', 'overlap', /"Postcode" is completely covered by "Save address"/);
  need(b5 && b5.severity === 'high', 'B5 field under the save bar');
  need(find('flow:order updates toggle', 'revert', /Order updates: On/), 'B6 stale fetch reverts the switch');
  need(find('flow:delivery then checkout', 'flow', /<div id="dsheet" class="backdrop">.*fully transparent/), 'B7 invisible backdrop');
  need(find('flow:mark all read', 'flow', /changed nothing on the screen/), 'B8 dead button');
  need(find('flow:order deep link back', 'dead-loop', /Back to orders/), 'B9 Back loops');
  const b10 = all.filter((i) => i.screen === '/inbox' && i.check === 'overlap');
  need(b10.length === 1 ? b10[0] : null, 'B10 badge over the preview, once');
  const b11 = find('/checkout', 'contrast', /Includes VAT/);
  need(b11 && b11.states.every((s) => s.startsWith('dark/')), 'B11 dark-mode contrast');
  const b12 = find('/filters', 'cutoff', /"Apply filters" .*below the bottom of the 667px-high screen/);
  need(b12 && b12.severity === 'high', 'B12 sheet off the bottom');
  const b13 = all.find((i) => i.screen === '/help' && i.check === 'overflow');
  need(b13 && b13.states.length === ALL, 'B13 chip row clipped, in all 8 states');
  need(find('/deals', 'tap-target', /"Dismiss" is 18×18px/), 'B14 small dismiss button');
  const b15 = find('/promo', 'cutoff', /"Enter a promo code" .*above the top of the scroll view/);
  need(b15, 'B15 content above the inner scroll view');
  assert.match(b15.fix, /translateY\(-140px\)/);

  const fixed = await sweepApp('bugs5-fixed', 3);
  assert.equal(lines(fixed.report.issues.filter((i) => i.severity !== 'low')), '');
  assert.equal(fixed.code, 0);
});

test('L5: a flow screen counts as already checked by its on-screen text, not by rows mounted off screen', async () => {
  const { seenIdentity } = await import('../src/sweep.js');
  const a = seenIdentity({ path: '/', texts: ['Browse', 'Row 1', 'Row 40'], onScreen: ['Browse', 'Row 1'] });
  const b = seenIdentity({ path: '/', texts: ['Browse', 'Row 1'], onScreen: ['Browse', 'Row 1'] });
  assert.equal(a, b);
  assert.notEqual(seenIdentity({ path: '/', texts: ['Browse'] }), seenIdentity({ path: '/', texts: ['Browse', 'Sheet open'] }));
});
