// Real Chrome running the flows in test/fixtures/flows. Every page waits generously (a toast stays 30 s, a value
// goes back 1.5 s after a tap and the flow then waits 6 s, a text goes 10 s after it showed and is watched for 15 s),
// so none of these results depends on how busy the machine is. Tests assert outcomes (did the step pass, what does
// the message say, is there a note), never which code path got there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCli, tmpDir, ROOT, PORTS, port } from './helpers.js';
import { readPng } from '../src/visual.js';

const DIR = path.join(ROOT, 'test', 'fixtures', 'flows');
let result;

async function sweep() {
  if (result) return result;
  const out = tmpDir();
  const r = await runCli(['run', '--serve', DIR, '--config', path.join(DIR, 'screensweep.config.json'), '--port', String(await port(PORTS.flows)), '--out', out, '--states', 'light/small/default-text', '--json'], { cwd: tmpDir(), timeout: 600000 });
  assert.equal(r.stderr, '');
  result = { code: r.code, report: JSON.parse(r.stdout), out };
  return result;
}
const flowIssues = (rep, name) => rep.issues.filter((i) => i.screen === `flow:${name}`);
const flowNotes = (rep, name) => rep.notes.filter((n) => n.screen.startsWith(`flow:${name}`));

test('expect: an inverted list (scaleY(-1)) and a column-reverse list are scrolled the way the browser does', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'inverted list'), []);
  assert.deepEqual(flowNotes(report, 'inverted list'), []);
});

test('expect: a closed panel (inert), stacked sticky headers, and a panel that never opens above a list scrolled to its end', async () => {
  const { report } = await sweep();
  const issues = flowIssues(report, 'panels');
  assert.equal(issues.length, 1, issues.map((i) => i.message).join('\n'));
  assert.equal(issues[0].severity, 'high');
  assert.match(
    issues[0].message,
    /^flow "panels" step 7 \(expect "Search this chat" visible\) failed: expected "Search this chat" to be visible, but it never became visible \(waited 5000 ms\); it is in the page \(1 match\) but a person cannot see it: not on top on the screen, and scrolling did not bring it into view; its box is at x \d+, y -\d+/,
  );
  // Only the broken panel is a note; the stacked sticky headers are all reachable.
  const notes = flowNotes(report, 'panels').filter((n) => n.kind === 'unreachable');
  assert.ok(notes.some((n) => /^"Search this chat" is rendered but not visible/.test(n.observed)));
  assert.ok(!notes.some((n) => /January|February|March|April/.test(n.text)), notes.map((n) => n.observed).join('\n'));
});

test('tap: an exact match beats a partial one, and a toast\'s Undo is tapped', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'exact chip'), []);
  assert.deepEqual(flowIssues(report, 'toast undo'), []);
});

test('tap: a target that is not there, one covered at its centre, and a tap that should navigate but does not', async () => {
  const { report } = await sweep();
  assert.deepEqual(
    flowIssues(report, 'missing tap').map((i) => i.message),
    ['flow "missing tap" step 2 (tap "Delete everything") failed: could not find "Delete everything" to tap within 10000 ms.'],
  );
  assert.deepEqual(
    flowIssues(report, 'covered tap').map((i) => i.message),
    ['flow "covered tap" step 2 (tap "Archive") failed: "Archive" was found, but the tap did not land within 10000 ms: <span class="dot"> was on top of it and would have taken the tap.'],
  );
  assert.deepEqual(
    flowIssues(report, 'goes nowhere').map((i) => i.message),
    ['flow "goes nowhere" step 2 (tap "Next page") failed: the step says it navigates, but the screen did not change within 10000 ms of the tap (same path, same text).'],
  );
  assert.ok(flowNotes(report, 'goes nowhere').some((n) => n.kind === 'no-change' && /After tapping "Next page" nothing in the page changed/.test(n.observed)));
});

test('timing notes: a silent rollback and a rollback with an alert are both revert notes, with evidence, and neither is an issue', async () => {
  const { report } = await sweep();
  for (const [name, re] of [
    ['silent rollback', /^After the action the screen showed "13 going" for \d+ ms, then "12 going" \(what it showed before\) came back\.$/],
    ['rollback with alert', /^After the action the screen showed "Booked for 18:00" for \d+ ms, then "No booking yet" \(what it showed before\) came back\.$/],
  ]) {
    assert.deepEqual(flowIssues(report, name), [], name);
    const n = flowNotes(report, name).find((x) => x.kind === 'revert');
    assert.ok(n, name);
    assert.match(n.observed, re);
    assert.match(n.step, /step 2 \(tap "/);
    assert.equal(n.severity, undefined);
    assert.equal(n.fix, undefined);
    // `during` is only there when a screenshot was taken while the text showed, so it is not asserted.
    for (const k of ['before', 'after', 'screenshot']) assert.ok(fs.existsSync(n.evidence[k]), `${name} ${k}`);
    assert.equal(n.selector, name === 'silent rollback' ? '#rsvp' : '#slot');
    assert.equal(n.rect, undefined);
    assert.equal(n.span, undefined);
    const size = (k) => readPng(n.evidence[k]);
    assert.ok(size('before').height < size('screenshot').height, 'the evidence is a crop around the element');
    assert.ok(n.sequence.length >= 3);
  }
});

test('expect: transient passes on text that already went; watch fails on text that goes while watched', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'offer flash'), []);
  assert.ok(flowNotes(report, 'offer flash').some((n) => n.kind === 'flicker' && /"Offer: two for one on seed packets" appeared for \d+ ms and then disappeared/.test(n.observed)));
  assert.deepEqual(
    flowIssues(report, 'draft watch').map((i) => i.message),
    ['flow "draft watch" step 3 (expect "Draft kept" visible) failed: "Draft kept" was visible at first, but no longer visible 15000 ms later (watch).'],
  );
});

test('the exit code counts issues only, and report.md lists the notes with their evidence', async () => {
  const { code, report, out } = await sweep();
  assert.equal(code, 1);
  assert.equal(report.summary.failing, report.issues.filter((i) => i.severity === 'high').length);
  const md = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
  assert.match(md, /### revert\n\n- \*\*flow:rollback with alert\*\* \(\/timing\.html\), light\/small\/default-text: After the action/);
  assert.match(md, / {2}- Evidence: before: notes\/\d{3}-timing\.html-light-small-default-text-revert-before\.png · /);
});

test('expect asks what is shown, not what takes taps: a toast, a label and text behind a dialog pass; what is under an opaque lid does not', async () => {
  const { report } = await sweep();
  // Its steps also check that text no one can scroll to is not visible, and that a tap skips a label that takes none.
  assert.deepEqual(flowIssues(report, 'shown not tappable'), []);
  assert.deepEqual(flowIssues(report, 'behind a dialog'), []);
  assert.ok(!flowNotes(report, 'shown not tappable').some((n) => n.kind === 'unreachable' && /Email address|Walk saved|Harbour walks/.test(n.text)));
  assert.deepEqual(
    flowIssues(report, 'tap under a lid').map((i) => i.message.replace(/its box is .* screen; /, '')),
    ['flow "tap under a lid" step 2 (tap "Seal cove ticket") failed: could not find "Seal cove ticket" to tap within 10000 ms: it is in the page (1 match) but a person cannot see it (not on top on the screen, and scrolling did not bring it into view; at its middle, <span class="lid"> is on top).'],
  );
});

test('browser dialogs are answered OK, and the messages and a failed step say so', async () => {
  const { report } = await sweep();
  // Deleted, renamed and the tip expected (transient) all pass; only the last expect, which nothing shows, fails.
  assert.deepEqual(
    flowIssues(report, 'browser dialogs').map((i) => i.message),
    ['flow "browser dialogs" step 8 (expect "Tip shown" visible) failed: expected "Tip shown" to be visible, but it never became visible (waited 5000 ms). Since the last action the app opened an alert dialog, "Hold a row to move it"; screensweep answered OK.'],
  );
  assert.ok(!flowNotes(report, 'browser dialogs').some((n) => n.kind === 'no-change'), 'a dialog is something that happened');
  assert.deepEqual(
    report.messages.filter((m) => /dialog/.test(m)),
    [
      'flow "browser dialogs" step 2 (tap "Delete list") [light/small/default-text]: the app opened a confirm dialog, "Delete this list?"; screensweep answered OK',
      'flow "browser dialogs" step 4 (tap "Rename list") [light/small/default-text]: the app opened a prompt dialog, "New name"; screensweep answered OK with its default text, "Allotment list"',
      'flow "browser dialogs" step 6 (tap "Show tip") [light/small/default-text]: the app opened an alert dialog, "Hold a row to move it"; screensweep answered OK',
    ],
  );
});

test('a failed request is a note, not an issue; the app\'s own console.error and an uncaught error are issues', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'handled 404'), []);
  const n = flowNotes(report, 'handled 404').find((x) => x.kind === 'request');
  assert.match(n.observed, /^GET http:\/\/127\.0\.0\.1:\d+\/session\.json was answered with HTTP 404\.$/, 'without the query string');
  assert.match(n.step, /step 2 \(tap "Sign in"\)/);
  assert.deepEqual(flowIssues(report, 'logged 404').map((i) => i.message), ['console.error: Sync failed: 404']);
  assert.match(flowIssues(report, 'thrown').map((i) => i.message).join(), /^Uncaught error: TypeError: [^,]+$/);
  assert.ok(!flowNotes(report, 'thrown').some((x) => x.kind === 'no-change'), 'the error already says it');
});

test('unreachable notes: rows under a toast name the toast; a header that comes back on scroll is not noted', async () => {
  const { report } = await sweep();
  const under = flowNotes(report, 'under a toast').filter((n) => n.kind === 'unreachable');
  assert.equal(under.length, 1);
  assert.match(under[0].observed, /^"Mooring 14" is under "Teal released" \(`[^`]+`, a live region: a toast or a banner\), and scrolling did not bring it clear: /);
  for (const name of ['hiding header, page', 'hiding header, list']) {
    assert.deepEqual(flowIssues(report, name), [], name);
    assert.deepEqual(flowNotes(report, name).map((n) => n.observed), [], name);
  }
});

test('flicker: an empty state shown before the data is noted, a text that says it is fetching is not', async () => {
  const { report } = await sweep();
  const notes = flowNotes(report, 'empty state');
  assert.equal(notes.length, 1, notes.map((n) => n.observed).join('\n'));
  assert.match(notes[0].observed, /^"No messages yet" appeared for \d+ ms and then disappeared while the screen loaded\.$/);
});

test('type fills a see-through field; a label is matched as a whole name; a counter is not a flicker', async () => {
  const { report } = await sweep();
  assert.deepEqual(flowIssues(report, 'see-through field'), []);
  assert.deepEqual(flowIssues(report, 'whole names'), [], '"Play", not "Open player"');
  assert.deepEqual(flowNotes(report, 'whole names').filter((n) => n.kind === 'flicker'), []);
});
