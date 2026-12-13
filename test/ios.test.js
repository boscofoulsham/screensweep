import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { IosDriver, sweepIos, deepLink, imageFlicker, CONTENT_SIZES } from '../src/drivers/ios.js';
import { defaults } from '../src/config.js';
import { buildStates } from '../src/states.js';
import { writePng } from '../src/visual.js';
import { tmpDir } from './helpers.js';

const DEVICES = {
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [{ name: 'iPhone SE (3rd generation)', udid: 'SE-17', state: 'Shutdown', isAvailable: true }],
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
      { name: 'iPhone SE (3rd generation)', udid: 'SE-18', state: 'Shutdown', isAvailable: true },
      { name: 'iPhone 16 Pro Max', udid: 'MAX-18', state: 'Booted', isAvailable: true },
    ],
    'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ name: 'Apple Watch', udid: 'W', state: 'Shutdown', isAvailable: true }],
  },
};

function png(color) {
  const p = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < 16; i++) p.data.set([...color, 255], i * 4);
  return p;
}

/** Fake exec that records every command and writes screenshots from a script of colours. */
function fakeExec(frames = () => [255, 255, 255]) {
  const calls = [];
  let shots = 0;
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const [, sub, ...rest] = args;
    if (sub === 'list') return { stdout: JSON.stringify(DEVICES), stderr: '' };
    if (sub === 'ui' && rest.length === 2) return { stdout: rest[1] === 'appearance' ? 'light\n' : 'large\n', stderr: '' };
    if (sub === 'io') writePng(rest[2], png(frames(shots++)));
    return { stdout: '', stderr: '' };
  };
  return { exec, calls };
}

test('refuses to run off macOS with a clear message', () => {
  assert.throws(() => new IosDriver({ platform: 'linux' }), /needs macOS with Xcode/);
});

test('deep links follow Expo Router (custom scheme or Expo Go /--/)', () => {
  assert.equal(deepLink('myapp://', '/settings'), 'myapp://settings');
  assert.equal(deepLink('myapp://', '/'), 'myapp://');
  assert.equal(deepLink('exp://127.0.0.1:8081/--/', '/user/42'), 'exp://127.0.0.1:8081/--/user/42');
  assert.equal(deepLink('exp://127.0.0.1:8081/--', '/a'), 'exp://127.0.0.1:8081/--/a');
  assert.throws(() => deepLink(null, '/'), /ios.urlPrefix/);
});

test('device resolution prefers booted, then the newest runtime; unknown names list what exists', async () => {
  const { exec } = fakeExec();
  const d = new IosDriver({ exec, platform: 'darwin' });
  assert.equal((await d.resolve('iPhone SE (3rd generation)')).udid, 'SE-18');
  assert.equal((await d.resolve('iPhone 16 Pro Max')).udid, 'MAX-18');
  await assert.rejects(d.resolve('iPhone 99'), /No available iOS simulator called "iPhone 99".*iPhone SE/);
  await assert.rejects(d.setContentSize('SE-18', 'huge'), /Unknown content size/);
  await assert.rejects(d.setAppearance('SE-18', 'sepia'), /light or dark/);
  assert.ok(CONTENT_SIZES.includes('accessibility-extra-extra-extra-large'));
});

test('sweep issues the exact simctl commands, then restores the simulator', async () => {
  const { exec, calls } = fakeExec();
  const config = defaults();
  config.ios.urlPrefix = 'myapp://';
  config.ios.captures = 2;
  const out = tmpDir();
  const states = buildStates({ filter: ['small', 'dark'] });
  const driver = new IosDriver({ exec, platform: 'darwin' });
  const r = await sweepIos({ config, routes: ['/', '/settings'], states, outDir: out, driver, wait: async () => {} });
  const shotPath = (route, key, f) => path.join(out, 'frames', `${route}__${key}__${f}.png`);
  const expected = [
    'xcrun simctl list devices available -j',
    'xcrun simctl bootstatus SE-18 -b',
    'xcrun simctl ui SE-18 appearance',
    'xcrun simctl ui SE-18 content_size',
    'xcrun simctl status_bar SE-18 override --time 9:41',
    'xcrun simctl ui SE-18 appearance dark',
    'xcrun simctl ui SE-18 content_size large',
    'xcrun simctl openurl SE-18 myapp://',
    `xcrun simctl io SE-18 screenshot ${shotPath('index', 'dark-small-default-text', 0)}`,
    `xcrun simctl io SE-18 screenshot ${shotPath('index', 'dark-small-default-text', 1)}`,
    'xcrun simctl openurl SE-18 myapp://settings',
  ];
  assert.deepEqual(calls.slice(0, expected.length), expected);
  assert.ok(calls.includes('xcrun simctl ui SE-18 content_size extra-extra-extra-large'));
  assert.deepEqual(calls.slice(-3), ['xcrun simctl ui SE-18 appearance light', 'xcrun simctl ui SE-18 content_size large', 'xcrun simctl status_bar SE-18 clear']);
  assert.equal(r.screens.length, 4);
  assert.equal(r.issues.length, 0);
  assert.ok(fs.existsSync(r.screens[0].screenshot));
});

test('image flicker (A→B→A across captures) and visual diff against a baseline', async () => {
  const seq = [[255, 255, 255], [0, 0, 0], [255, 255, 255]];
  const { exec } = fakeExec((i) => seq[i % 3]);
  const config = defaults();
  config.ios.urlPrefix = 'myapp://';
  config.ios.captures = 3;
  const out = tmpDir();
  fs.mkdirSync(path.join(out, 'baseline'));
  writePng(path.join(out, 'baseline', 'index__light-small-default-text.png'), png([0, 128, 0]));
  const driver = new IosDriver({ exec, platform: 'darwin' });
  const r = await sweepIos({ config, routes: ['/'], states: buildStates({ filter: ['light/small/default-text'] }), outDir: out, driver, wait: async () => {} });
  // visual-diff is an exact check (an issue); image flicker needs judging (a note with the three frames).
  assert.deepEqual(r.issues.map((i) => i.check), ['visual-diff']);
  assert.equal(r.notes.length, 1);
  assert.equal(r.notes[0].kind, 'flicker');
  assert.match(r.notes[0].observed, /frames 1 → 2 → 3/);
  assert.equal(r.notes[0].severity, undefined);
  assert.ok(fs.existsSync(r.notes[0].evidence.during));
  assert.equal(imageFlicker([png([1, 1, 1]), png([1, 1, 1])]).length, 0);
});

test('unknown viewport device is a usage error', async () => {
  const { exec } = fakeExec();
  const config = defaults();
  config.ios.urlPrefix = 'myapp://';
  config.viewports.tablet = { width: 768, height: 1024 };
  const driver = new IosDriver({ exec, platform: 'darwin' });
  await assert.rejects(
    sweepIos({ config, routes: ['/'], states: buildStates({ viewports: config.viewports, filter: ['tablet', 'light', 'default-text'] }), outDir: tmpDir(), driver, wait: async () => {} }),
    /No simulator configured for viewport "tablet"/,
  );
});
