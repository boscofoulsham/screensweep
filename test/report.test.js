import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReport, renderMarkdown, renderSummary, writeReport, loadKnown, failing } from '../src/report.js';
import { fingerprint, ignored, confirmIssues } from '../src/sweep.js';
import { makeColours } from '../src/util.js';
import { tmpDir } from './helpers.js';

const issue = (over) => {
  const i = { check: 'contrast', severity: 'medium', screen: '/', path: '/', state: 'light/small/default-text', message: 'Low contrast', fix: 'Darken it', selector: 'p', text: 'Hi', key: 'k', ...over };
  return { ...i, fingerprint: fingerprint(i) };
};
const meta = { version: '0.1.0', driver: 'web', url: 'http://x', routes: ['/', '/a'], states: ['light/small/default-text', 'dark/small/default-text'], flows: [] };

test('fingerprints are stable and depend on check, path, state and key only', () => {
  assert.equal(fingerprint(issue({ message: 'changed wording' })), fingerprint(issue({})));
  assert.notEqual(fingerprint(issue({ state: 'dark/small/default-text' })), fingerprint(issue({})));
});

test('known issues do not fail the run; new ones at the threshold do', () => {
  const a = issue({});
  const b = issue({ check: 'overlap', severity: 'high', key: 'o' });
  const c = issue({ check: 'tap-target', severity: 'low', key: 't' });
  const result = { issues: [a, b, c], screens: [], notes: [], durationMs: 1000 };
  let r = buildReport({ meta, result, known: new Set([b.fingerprint]), failOn: 'medium' });
  assert.equal(r.summary.total, 3);
  assert.equal(r.summary.new, 2);
  assert.equal(r.summary.failing, 1);
  assert.equal(r.summary.exitCode, 1);
  assert.equal(r.issues[0].check, 'overlap'); // sorted by severity
  r = buildReport({ meta, result, known: new Set([a.fingerprint, b.fingerprint]), failOn: 'medium' });
  assert.equal(r.summary.exitCode, 0);
  r = buildReport({ meta, result, known: new Set(), failOn: 'none' });
  assert.equal(r.summary.exitCode, 0);
  assert.equal(failing(r.issues, 'low').length, 3);
});

test('markdown groups by screen and by the states an issue appears in', () => {
  const both = ['light/small/default-text', 'dark/small/default-text'].map((state) => issue({ state }));
  const darkOnly = issue({ state: 'dark/small/default-text', screen: '/a', path: '/a', key: 'd', message: 'Dark only', crop: '/tmp/out/shots/1.png' });
  const r = buildReport({ meta, result: { issues: [...both, darkOnly], screens: [], notes: ['a note'], durationMs: 5 }, known: new Set(), failOn: 'medium' });
  const md = renderMarkdown({ ...r, skippedRoutes: [{ pattern: '/u/[id]', file: 'u/[id].tsx', reason: 'needs id' }] }, '/tmp/out');
  assert.match(md, /## \/\n\n### All 2 states\n\n- \*\*\[medium\] contrast\*\*: Low contrast/);
  assert.match(md, /## \/a\n\n### dark\/small\/default-text/);
  assert.match(md, /Screenshot: shots\/1\.png/);
  assert.match(md, /Suggested fix: Darken it/);
  assert.match(md, /## Skipped routes/);
  assert.match(md, /## Notes\n\n- a note/);
  const clean = renderMarkdown(buildReport({ meta, result: { issues: [], screens: [], notes: [], durationMs: 5 }, known: new Set(), failOn: 'medium' }), '/tmp/out');
  assert.match(clean, /No issues found/);
});

test('summary has no colour codes when not a TTY or NO_COLOR is set', () => {
  const r = buildReport({ meta, result: { issues: [issue({})], screens: [], notes: [], durationMs: 1500 }, known: new Set(), failOn: 'medium' });
  const plain = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.ok(!plain.includes('\x1b['));
  assert.match(plain, /Exit 1: 1 new issue at medium or above/);
  const noColor = makeColours({ isTTY: true }, { NO_COLOR: '' });
  assert.equal(noColor.enabled, false);
  assert.equal(makeColours({ isTTY: true }, {}).enabled, true);
});

test('report files are written and known issues load back', () => {
  const dir = tmpDir();
  const r = buildReport({ meta, result: { issues: [issue({})], screens: [], notes: [], durationMs: 1 }, known: new Set(), failOn: 'medium' });
  const p = writeReport(r, dir);
  assert.ok(fs.existsSync(p.md));
  assert.equal(JSON.parse(fs.readFileSync(p.json, 'utf8')).summary.total, 1);
  assert.equal(loadKnown(dir).size, 0);
  fs.mkdirSync(path.join(dir, 'baseline'));
  fs.writeFileSync(path.join(dir, 'baseline', 'issues.json'), JSON.stringify({ issues: [{ fingerprint: 'abc' }] }));
  assert.ok(loadKnown(dir).has('abc'));
  fs.writeFileSync(path.join(dir, 'baseline', 'issues.json'), 'broken');
  assert.equal(loadKnown(dir).size, 0);
});

test('ignore rules match by check, route glob, state, selector and text', () => {
  const i = issue({ path: '/settings/a', selector: '.hint', text: 'Your name is shown' });
  assert.equal(ignored(i, [{ check: 'contrast' }]), true);
  assert.equal(ignored(i, [{ route: '/settings/*' }]), true);
  assert.equal(ignored(i, [{ route: '/profile' }]), false);
  assert.equal(ignored(i, [{ check: 'contrast', state: 'dark/*' }]), false);
  assert.equal(ignored(i, [{ selector: '.hint', text: 'name is' }]), true);
  assert.equal(ignored(i, [{ text: 'nope' }]), false);
  assert.equal(ignored({ ...i, selector: null }, [{ selector: '.hint' }]), false);
});

test('report names the route source file from Expo Router discovery, and pluralises counts', () => {
  const i = issue({ path: '/settings', screen: '/settings' });
  const r = buildReport({
    meta: { ...meta, routes: ['/settings'], states: ['light/small/default-text'], routeFiles: { '/settings': 'app/(tabs)/settings.tsx' } },
    result: { issues: [i], screens: [{ screen: '/settings', path: '/settings', state: 'light/small/default-text', screenshot: '/x.png' }], notes: [], durationMs: 1 },
    known: new Set(),
    failOn: 'medium',
  });
  assert.equal(r.issues[0].sourceFile, 'app/(tabs)/settings.tsx');
  assert.equal(r.screens[0].sourceFile, 'app/(tabs)/settings.tsx');
  assert.match(renderMarkdown(r, '/tmp'), /## \/settings · source: `app\/\(tabs\)\/settings\.tsx`/);
  const summary = renderSummary(r, { md: 'r.md', json: 'r.json' }, makeColours({ isTTY: false }, {}));
  assert.match(summary, /\(1 route × 1 state\)/);
});

test('timing issues seen only once are downgraded to low; confirmed and other issues are untouched', () => {
  const flick = { check: 'flicker', severity: 'medium', key: 'f1', message: 'Screen flickers.' };
  const rev = { check: 'revert', severity: 'high', key: 'r1', message: 'Reverted.' };
  const ovl = { check: 'overlap', severity: 'high', key: 'o1', message: 'Overlap.' };
  const out = confirmIssues([flick, rev, ovl], new Set(['revert|r1']), 'running the flow a second time');
  assert.equal(out[0].severity, 'low');
  assert.match(out[0].message, /Seen once: not reproduced on running the flow a second time/);
  assert.equal(out[1].severity, 'high');
  assert.equal(out[2], ovl);
});
