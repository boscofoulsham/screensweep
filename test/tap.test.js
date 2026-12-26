// The tap step on a fake driver: one timeout for finding and tapping, and a target that was re-rendered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sweep } from '../src/sweep.js';

const step = { kind: 'tap', target: { text: 'Undo' } };
const handle = { dispose: async () => {} };
function sweepWith(driver, stepTimeout = 3000) {
  return new Sweep({ config: { stepTimeout, checks: {}, flicker: { ignoreText: [] } }, driver, baseUrl: 'http://x', routes: [], states: [], outDir: '/nowhere' });
}

test('tap: finding the target and tapping it share one timeout', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const given = [];
  const s = sweepWith({
    waitForTarget: async (page, target, timeout) => {
      given.push(timeout);
      t.mock.timers.setTime(3200); // took 2.2 s to appear
      return { handle };
    },
    tap: async (page, h, timeout) => given.push(timeout),
  });
  await s.tapStep({}, step);
  assert.deepEqual(given, [3000, 800]);
});

test('tap: a target replaced by a re-render is looked for again; one that went for good says so', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let taps = 0;
  const detached = async () => {
    if (++taps === 1) throw new Error('elementHandle.tap: Element is not attached to the DOM');
  };
  await sweepWith({ waitForTarget: async () => ({ handle }), tap: detached }).tapStep({}, step);
  assert.equal(taps, 2);

  taps = 0;
  let looks = 0;
  const gone = sweepWith({ waitForTarget: async () => (++looks === 1 ? { handle } : { handle: null, hidden: 0, present: 0 }), tap: detached });
  await assert.rejects(gone.tapStep({}, step), (e) => {
    assert.equal(e.message, '"Undo" was found, but the tap did not land within 3000 ms: it went away before the tap landed');
    assert.match(e.fix, /If it is in a toast, compare how long the toast stays/);
    return true;
  });
});

test('tap: any other failure is not retried, so nothing is tapped twice', async () => {
  let taps = 0;
  const s = sweepWith({
    waitForTarget: async () => ({ handle }),
    tap: async () => {
      taps++;
      throw new Error('elementHandle.tap: Execution context was destroyed, most likely because of a navigation');
    },
  });
  await assert.rejects(s.tapStep({}, step), /the tap did not land within 3000 ms: Playwright: Execution context was destroyed/);
  assert.equal(taps, 1);
});
