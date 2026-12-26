import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, validateConfig, defaults, normaliseStep, describeStep, DEFAULT_JUDGE_MODEL, CHECK_IDS, NOTE_KINDS } from '../src/config.js';
import { UsageError } from '../src/util.js';
import { tmpDir } from './helpers.js';

const v = (over) => validateConfig({ ...defaults(), ...over }, Object.keys(over));

test('defaults load when there is no config file', () => {
  const { config, path: p } = loadConfig({ cwd: tmpDir() });
  assert.equal(p, null);
  assert.equal(config.url, 'http://localhost:8081');
  assert.equal(config.failOn, 'high');
  assert.equal(config.judge.model, DEFAULT_JUDGE_MODEL);
});

test('a config file is merged over the defaults (deeply)', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'screensweep.config.json'), JSON.stringify({ url: 'http://localhost:3000', burst: { duration: 500 } }));
  const { config } = loadConfig({ cwd: dir });
  assert.equal(config.url, 'http://localhost:3000');
  assert.equal(config.burst.duration, 500);
  assert.equal(config.burst.interval, 150);
});

test('bad config is a UsageError with a helpful message', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'screensweep.config.json'), '{not json');
  assert.throws(() => loadConfig({ cwd: dir }), (e) => e instanceof UsageError && /not valid JSON/.test(e.message));
  fs.writeFileSync(path.join(dir, 'screensweep.config.json'), '[]');
  assert.throws(() => loadConfig({ cwd: dir }), /JSON object/);
  assert.throws(() => loadConfig({ cwd: dir, file: 'missing.json' }), /not found/);
  assert.throws(() => v({ colour: 'red' }), /Unknown config key "colour"/);
  assert.throws(() => v({ routes: ['settings'] }), /start with "\/"/);
  assert.throws(() => v({ driver: 'android' }), /"driver"/);
  assert.throws(() => v({ failOn: 'critical' }), /failOn/);
  assert.throws(() => v({ checks: { spelling: true } }), /Unknown check/);
  assert.throws(() => v({ ignore: [{ checkk: 'x' }] }), /Unknown key "checkk"/);
  assert.throws(() => v({ concurrency: 0 }), /concurrency/);
  assert.throws(() => v({ flicker: { ignoreText: ['('], maxFlashMs: 1000 } }), /regular expression/);
  assert.throws(() => v({ viewports: { small: { width: 0, height: 1 } } }), /viewport "small"/);
  assert.throws(() => v({ largeTextScale: 9 }), /largeTextScale/);
  assert.throws(() => v({ flows: [{ name: 'a', steps: [{ tap: 'x' }] }] }), /first step must be a "goto"/);
  assert.throws(() => v({ flows: [{ name: 'a', steps: [{ goto: '/' }] }, { name: 'a', steps: [{ goto: '/' }] }] }), /unique/);
  assert.throws(() => v({ stepTimeout: 50 }), /"stepTimeout" must be a whole number of milliseconds from 100 to 60000/);
  assert.throws(() => v({ expectTimeout: 1.5 }), /"expectTimeout"/);
});

test('"checks" switches exact checks and notes on and off; older note names still work', () => {
  const c = v({ checks: { ...defaults().checks, contrast: false, flicker: false, cutoff: false, overlap: false, 'dead-loop': false }, ignore: [{ check: 'overlap' }] });
  assert.equal(c.checks.contrast, false);
  assert.equal(c.checks.flicker, false);
  assert.equal(c.checks.unreachable, false, 'cutoff is the old name of the unreachable note');
  assert.equal(c.checks.covered, false, 'overlap is the old name of the covered note');
  assert.equal(c.checks.loop, false, 'dead-loop is the old name of the loop note');
  assert.equal(c.checks.overflow, true);
  assert.equal(c.ignore[0].check, 'covered');
  for (const k of [...CHECK_IDS, ...NOTE_KINDS]) assert.ok(k in defaults().checks, k);
  assert.ok(!CHECK_IDS.some((k) => NOTE_KINDS.includes(k)), 'an id is either an exact check or a note');
});

test('flow steps normalise shorthands and reject typos', () => {
  assert.deepEqual(normaliseStep({ goto: '/x' }, 's'), { kind: 'goto', route: '/x' });
  assert.deepEqual(normaliseStep({ tap: 'Save' }, 's'), { kind: 'tap', target: { plain: 'Save' }, navigates: false });
  assert.deepEqual(normaliseStep({ tap: { testID: 'send' }, navigates: true }, 's').navigates, true);
  assert.deepEqual(normaliseStep({ type: { target: 'Name', text: 'Sam' } }, 's').target, { plain: 'Name' });
  assert.deepEqual(normaliseStep({ expect: 'Saved' }, 's'), { kind: 'expect', target: { plain: 'Saved' }, visible: true, transient: false, watch: null });
  const e = normaliseStep({ expect: { testID: 'tick', visible: false } }, 's');
  assert.equal(e.visible, false);
  assert.deepEqual(e.target, { testID: 'tick' });
  assert.equal(normaliseStep({ expect: 'Copied', transient: true }, 's').transient, true);
  assert.throws(() => normaliseStep({ expect: 'Copied', visible: false, transient: true }, 's'), /"transient" is about something that shows briefly/);
  assert.equal(normaliseStep({ wait: 100 }, 's').ms, 100);
  assert.deepEqual(normaliseStep({ reload: true }, 's'), { kind: 'reload' });
  assert.throws(() => normaliseStep({ tapp: 'x' }, 'flow "f" step 2'), /flow "f" step 2: a step needs exactly one/);
  assert.throws(() => normaliseStep({ tap: 'x', navigate: true }, 's'), /unknown step key "navigate"/);
  assert.throws(() => normaliseStep({ tap: { txt: 'x' } }, 's'), /unknown target key "txt"/);
  assert.throws(() => normaliseStep({ tap: {} }, 's'), /needs one of/);
  assert.throws(() => normaliseStep({ tap: '' }, 's'), /target must be a string or an object/);
  assert.throws(() => normaliseStep({ tap: { testID: 'a', text: 'b' } }, 's'), /needs one of .*, not testID and text together/);
  assert.throws(() => normaliseStep({ tap: { text: 'b', name: 'c' } }, 's'), /"name" goes with "role"/);
  assert.throws(() => normaliseStep({ tap: { text: 'b', nth: '1' } }, 's'), /"nth" must be a whole number/);
  for (const gone of [{ match: 'word' }, { exact: true }]) {
    assert.throws(() => normaliseStep({ expect: { text: 'b', ...gone } }, 'flow "f" step 2'), /^UsageError: flow "f" step 2: "(match|exact)" is gone\. Targets always match exactly; to match part of a text, use a Playwright selector/);
  }
  assert.throws(() => normaliseStep({ wait: 'soon' }, 's'), /milliseconds/);
  // `watch` is checked like `wait` (round 8 review, L3).
  assert.equal(normaliseStep({ expect: 'Saved', watch: 1500 }, 's').watch, 1500);
  assert.equal(normaliseStep({ expect: 'Saved', watch: 0 }, 's').watch, 0);
  assert.throws(() => normaliseStep({ expect: 'Saved', watch: '1500ms' }, 'flow "f" step 3'), /flow "f" step 3: "watch" needs a number of milliseconds \(0-60000\)/);
  assert.throws(() => normaliseStep({ expect: 'Saved', watch: -200 }, 's'), /"watch" needs a number of milliseconds/);
  assert.throws(() => normaliseStep({ goto: 'x' }, 's'), /starting with/);
  assert.throws(() => normaliseStep({ type: { text: 'x' } }, 's'), /"type" needs/);
  assert.equal(describeStep(normaliseStep({ tap: { role: 'button', name: 'Go' } }, 's')), 'tap button "Go"');
  assert.equal(describeStep(normaliseStep({ expect: { testID: 't', visible: false } }, 's')), 'expect testID "t" not visible');
});
