// tap, type and expect in real Chrome: which element a target means, one timeout, and what a failed step says.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Sweep } from '../src/sweep.js';
import { WebDriver, playwrightReason, ambiguous } from '../src/drivers/web.js';
import { defaults, normaliseStep } from '../src/config.js';

const config = { ...defaults(), stepTimeout: 1500, expectTimeout: 1500 };
let driver;
let page;
let sweep;
before(async () => {
  driver = await WebDriver.launch(config);
  page = await driver.newPage(await driver.newContext({ viewport: { width: 375, height: 667 }, scheme: 'light', largeText: false }));
  sweep = new Sweep({ config, driver, baseUrl: 'http://x', routes: [], states: [], outDir: '/nowhere' });
});
after(() => driver.close());

const show = async (html) => {
  await page.goto('about:blank');
  await page.setContent(`${html}<p id="log"></p><script>document.onclick = (e) => { document.getElementById('log').textContent = 'hit ' + (e.target.id || e.target.tagName); };</script>`);
};
const run = (raw) => {
  const step = normaliseStep(raw, 'step');
  if (step.kind === 'tap') return sweep.onTarget(page, step.target, config.stepTimeout, (loc, left) => driver.tap(page, loc, left));
  if (step.kind === 'type') return sweep.onTarget(page, step.target, config.stepTimeout, (loc, left) => loc.fill(step.text, { timeout: left() }));
  return sweep.expectStep(page, step, [], 0, false);
};
const says = async (raw, message, more = () => {}) => {
  await assert.rejects(run(raw), (e) => {
    if (typeof message === 'string') assert.equal(e.message, message);
    else assert.match(e.message, message);
    more(e);
    return true;
  });
};
const hit = async (raw) => {
  await run(raw);
  return page.locator('#log').textContent();
};

test('a plain string: the name of a control, then a label or placeholder, then text', async () => {
  await show('<p id="t">Save</p><label for="f">Save</label><progress id="f"></progress><button id="b">Save</button>');
  assert.equal(await hit({ tap: 'Save' }), 'hit b', 'a control wins, though the text and the label come first');
  await show('<p id="t">Town</p><div id="d" aria-label="Town">x</div>');
  assert.equal(await hit({ tap: 'Town' }), 'hit d', 'then a label');
  await show('<p id="t">Rust</p><p>Rusty nails</p><p>rust</p>');
  assert.equal(await hit({ tap: 'Rust' }), 'hit t', 'then text, whole and in the same case');
  await show('<input id="p" placeholder="Search"><p>Search</p>');
  await run({ type: { target: 'Search', text: 'oak' } });
  assert.equal(await page.locator('#p').inputValue(), 'oak');
});

test('more than one visible match is a question for the flow; hidden ones do not count; role, name, selector and nth answer it', async () => {
  await show('<ul><li>Oats <button id="a">Delete</button></li><li>Rye <button id="b">Delete</button></li></ul><button id="c" style="display:none">Delete</button><button id="u">Undo</button><button style="visibility:hidden">Undo</button><p style="display:none">Rye bread</p><p>Rye bread</p>');
  for (const raw of [{ tap: 'Delete' }, { expect: 'Delete' }, { tap: { role: 'button', name: 'Delete' } }]) {
    await says(raw, /^(button )?"Delete" matches 2 elements: say which\. \(0\) <button id="a">Delete<\/button> .*; \(1\) <button id="b">Delete<\/button> /, (e) => assert.match(e.fix, /^This is a flow to fix, not a bug in the app: /));
  }
  assert.equal(await hit({ tap: 'Undo' }), 'hit u');
  await run({ expect: 'Rye bread' });
  assert.equal(await hit({ tap: { role: 'button', name: 'Delete', nth: 1 } }), 'hit b');
  assert.equal(await hit({ tap: { selector: 'li:has-text("Oats") button' } }), 'hit a');
  await run({ expect: 'Delete', visible: true }).catch((e) => assert.equal(e.abort, false, 'a failed expect does not end the flow'));
});

test('nothing is matched in part; the message names what is close', async () => {
  await show('<button>Read all messages</button><p style="display:none">Read</p><label for="m">Your e-mail (work)</label><input id="m" data-testid="mail"><iframe srcdoc="<button>Pay now</button>"></iframe>');
  const flow = (e) => assert.match(e.fix, /^Probably a flow to fix, not a bug in the app: /);
  await says({ tap: 'Read' }, 'nothing visible matched "Read" within 1500 ms; 1 in the page, but not visible (no size, or visibility: hidden); a target matches whole, and this only contains it: "Read all messages" (to match a part: {"selector": "text=Read"})', flow);
  await says({ type: { target: 'mail', text: 'x' } }, 'nothing visible matched "mail" within 1500 ms; a target matches whole, and this only contains it: "Your e-mail (work)" (to match a part: {"selector": "text=mail"}); it is a testID here: write {"testID": "mail"}', flow);
  await says({ tap: 'Pay now' }, 'nothing visible matched "Pay now" within 1500 ms; it is inside an iframe, where steps do not look', flow);
  await says({ tap: 'Nowhere' }, 'nothing visible matched "Nowhere" within 1500 ms', (e) => assert.equal(e.fix, null));
  await run({ type: { target: { testID: 'mail' }, text: 'x' } });
});

test('a tap that cannot land gives Playwright\'s reason, shortened, within one timeout', async () => {
  await show('<div style="position:relative;width:100px"><button>Pay</button><span class="veil" style="position:absolute;inset:0"></span></div><button disabled>Send</button><p id="x">Words</p>');
  const start = Date.now();
  await says({ tap: 'Pay' }, '"Pay", waited 1500 ms: <span class="veil"></span> intercepts pointer events');
  assert.ok(Date.now() - start < 2900, 'finding and tapping share the timeout');
  await says({ tap: 'Send' }, '"Send", waited 1500 ms: element is not enabled');
  await says({ type: { target: 'Words', text: 'x' } }, /^"Words": Element is not an <input>/);
});

test('controls in an open shadow root are found, and a tap on one is never a no-change note', async () => {
  await show('<x-card></x-card>');
  await page.evaluate(`document.querySelector('x-card').attachShadow({ mode: 'open' }).innerHTML = '<button>Spotted</button>'`);
  assert.equal(await hit({ tap: 'Spotted' }), 'hit X-CARD');
  assert.equal(page.__ss.tapped.unseen, true);
  await show('<button id="b">Plain</button>');
  await run({ tap: 'Plain' });
  assert.deepEqual([page.__ss.tapped.unseen, page.__ss.tapped.text, page.__ss.tapped.at.selector], [false, 'Plain', '#b']);
});

test('finding and acting share one timeout', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const given = [];
  const s = new Sweep({ config, driver: { find: async (p, target, timeout) => (given.push(timeout), t.mock.timers.setTime(3200), {}) }, baseUrl: 'http://x', routes: [], states: [], outDir: '/nowhere' });
  await s.onTarget({}, { plain: 'Undo' }, 3000, async (loc, left) => given.push(left()));
  assert.deepEqual(given, [3000, 800]);
});

test('expect: visible and hidden are Playwright\'s; off the screen or under something still counts as visible', async () => {
  await show('<p style="position:fixed;left:-900px">Parked</p><div style="position:relative"><p>Under</p><div style="position:absolute;inset:0;background:#fff"></div></div><p style="display:none">Gone</p>');
  await run({ expect: 'Parked' });
  await run({ expect: 'Under' });
  await run({ expect: 'Gone', visible: false });
  await says({ expect: 'Under', visible: false }, '"Under" is still visible after 1500 ms: locator resolved to visible <p>Under</p>');
  await says({ expect: { selector: 'p >>> [' }, visible: false }, /^selector p >>> \[: (?!.*still visible)/);
  await page.evaluate(`setTimeout(() => document.querySelector('p[style*=none]').removeAttribute('style'), 300)`);
  await run({ expect: 'Gone' });
});

test('playwrightReason and ambiguous read the errors of a Playwright version that words them as now', () => {
  assert.equal(playwrightReason(new Error('locator.click: Timeout 9ms exceeded.\nCall log:\n\x1b[2m  - waiting for x\x1b[22m\n\x1b[2m    3 × element is not stable\x1b[22m\n\x1b[2m  - retrying click action\x1b[22m')), 'element is not stable');
  assert.equal(playwrightReason(new Error('locator.click: Error: Something else')), 'Something else');
  assert.equal(playwrightReason(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://x/\nCall log:')), 'net::ERR_CONNECTION_REFUSED at http://x/');
  assert.equal(ambiguous(new Error('Timeout')), null);
});
