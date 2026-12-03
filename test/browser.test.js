// Real Chrome against fixture pages: true positives for every layout/behaviour check,
// and zero issues on pages full of intended patterns that naive checks get wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, SITE, PORTS, port } from './helpers.js';

const distinct = (issues) => {
  const seen = new Map();
  for (const i of issues) {
    const k = `${i.screen}|${i.check}|${i.key}`;
    if (!seen.has(k)) seen.set(k, { ...i, states: [] });
    seen.get(k).states.push(i.state);
  }
  return [...seen.values()];
};

test('no false positives on intended-but-tricky patterns, in all 8 states', async () => {
  const out = tmpDir();
  const r = await runCli(['run', '--config', path.join(SITE, 'screensweep.config.json'), '--serve', SITE, '--port', String(await port(PORTS.browser)), '--out', out, '--json', '--fail-on', 'low']);
  assert.equal(r.stderr, '');
  const report = JSON.parse(r.stdout);
  const lines = report.issues.map((i) => `${i.screen} [${i.state}] ${i.check}: ${i.message}`);
  assert.deepEqual(lines, [], 'expected no issues on the clean fixtures');
  assert.equal(r.code, 0);
  assert.equal(report.states.length, 8);
  assert.equal(report.summary.screensChecked >= 16, true);
});

test('true positives for each check on the buggy fixtures', async () => {
  const out = tmpDir();
  const r = await runCli([
    'run',
    '--config',
    path.join(SITE, 'tp.config.json'),
    '--serve',
    SITE,
    '--port',
    String(await port(PORTS.browser + 1)),
    '--out',
    out,
    '--json',
    '--states',
    'small,light,dark,default-text',
  ]);
  assert.equal(r.code, 1, r.stderr);
  const report = JSON.parse(r.stdout);
  const issues = distinct(report.issues);
  const find = (screen, check, re) => issues.find((i) => i.screen === screen && i.check === check && re.test(i.message));
  const must = [
    ['/tp-layout.html', 'overflow', /cut off vertically/],
    ['/tp-layout.html', 'overflow', /past the left edge/],
    ['/tp-layout.html', 'overlap', /"First paragraph text here" and "Second paragraph lands on top" overlap/],
    ['/tp-layout.html', 'tap-target', /"Tiny" is 16×16px/],
    ['/tp-layout.html', 'tap-target', /"Smallish" is 30×30px/],
    ['/tp-layout.html', 'contrast', /"Faint helper text"/],
    ['/tp-bars.html', 'cutoff', /"Hidden title".*header pinned to the top/],
    ['/tp-bars.html', 'cutoff', /"Last line of the page".*bottom.*scrolled to the end/],
    ['/tp-above.html', 'cutoff', /"Too high" starts \d+px above the top/],
    ['/tp-dark.html', 'contrast', /#333333 on #121212/],
    ['/tp-errors.html', 'console-error', /Uncaught error: TypeError/],
    ['/tp-flicker.html', 'flicker', /"3 friends" was replaced by "0 friends"/],
    ['flow:refresh', 'flicker', /"3 friends" was replaced by "No friends yet"/],
    ['flow:dead button', 'dead-loop', /Tapping "Continue".*did nothing.*after 2 taps/],
    ['flow:lost on reload', 'revert', /"Name: Sam Taylor" was showing.*gone after.*reload/],
  ];
  for (const [screen, check, re] of must) assert.ok(find(screen, check, re), `missing ${check} on ${screen} matching ${re}\n${issues.map((i) => `${i.screen} ${i.check}: ${i.message}`).join('\n')}`);
  // The header overlap is reported once, as cutoff (not again as overlap).
  assert.equal(issues.filter((i) => i.screen === '/tp-bars.html' && i.check === 'overlap').length, 0);
  // Dark-only contrast is reported only in dark states.
  const dark = find('/tp-dark.html', 'contrast', /#333333/);
  assert.ok(dark.states.every((s) => s.startsWith('dark/')));
  assert.equal(dark.states.length, 1);
  // Every issue with an element has a crop on disk.
  for (const i of report.issues.filter((x) => x.selector && ['overlap', 'overflow', 'tap-target', 'contrast'].includes(x.check))) assert.ok(i.crop && fs.existsSync(i.crop), `crop for ${i.message}`);
  // Nothing else slipped in: every distinct issue is one we planted.
  const unexpected = issues.filter((i) => !must.some(([s, c, re]) => i.screen === s && i.check === c && re.test(i.message)));
  assert.deepEqual(unexpected.map((i) => `${i.screen} ${i.check}: ${i.message}`), []);
});

test('N1: expect handles apostrophes, quotes, emoji, RTL and symbols in the default match mode', async () => {
  const out = tmpDir();
  const r = await runCli(['run', '--config', path.join(SITE, 'expect.config.json'), '--serve', SITE, '--port', String(await port(PORTS.browser + 2)), '--out', out, '--json', '--fail-on', 'low']);
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.issues.map((i) => `${i.screen} ${i.check}: ${i.message}`), []);
  assert.equal(r.code, 0);
});

test('data-screensweep-ignore suppresses all checks or the listed ones; nothing else is hidden', async () => {
  const out = tmpDir();
  const r = await runCli(['run', '--serve', SITE, '--routes', '/ignore.html', '--states', 'light/small/default-text', '--port', String(await port(PORTS.browser + 3)), '--out', out, '--json', '--fail-on', 'low']);
  const report = JSON.parse(r.stdout);
  const got = report.issues.map((i) => `${i.check}: ${i.text}`).sort();
  assert.deepEqual(got, ['contrast: Faint text that is reported', 'tap-target: Reported tiny']);
});
