// Orchestrates a sweep: every route × state, then every flow, then visual diff and the report data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runLayoutChecks, consoleIssues } from './checks.js';
import { analyseFlicker, compileIgnore, windowEntries, screenIdentity, contentByScheme } from './timeline.js';
import { readPng, writePng, cropWithBox, diffPngs, diffBounds } from './visual.js';
import { describeStep, describeTarget } from './config.js';
import { textMatches } from './drivers/web.js';
import { slug, sleep, truncate } from './util.js';

export function fingerprint(issue) {
  const raw = `${issue.check}|${issue.path}|${issue.state}|${issue.key}`;
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
}

/** Does an `ignore` rule match this issue? Strings match exactly or as "*" globs; text matches as a substring. */
export function ignored(issue, rules) {
  const glob = (pat, v) => {
    if (pat === undefined) return true;
    if (v === null || v === undefined) return false;
    const re = new RegExp(`^${String(pat).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return re.test(String(v));
  };
  return rules.some(
    (r) =>
      glob(r.check, issue.check) &&
      glob(r.route, issue.path) &&
      glob(r.state, issue.state) &&
      glob(r.selector, issue.selector) &&
      (r.text === undefined || String(issue.text ?? '').includes(r.text) || String(issue.message).includes(r.text)),
  );
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export class Sweep {
  constructor({ config, driver, baseUrl, routes, states, outDir, log = () => {} }) {
    this.config = config;
    this.driver = driver;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.routes = routes;
    this.states = states;
    this.outDir = outDir;
    this.log = log;
    this.ignoreRe = compileIgnore(config.flicker.ignoreText);
    this.screens = [];
    this.issues = [];
    this.notes = [];
    this.cropCount = 0;
    this.checkedIdentities = new Map(); // state id -> Set(identity)
    this.flowScreens = []; // screens reached by flows, reported after all jobs finish (see run())
    this.captured = []; // route screens captured, checked and recorded after all jobs finish (see run())
    this.urgent = 0; // flows about to tap something in a toast (see runFlowOnce): other jobs hold back captures
    this.on = (id) => config.checks[id] !== false;
  }

  dirs() {
    return {
      current: path.join(this.outDir, 'current'),
      shots: path.join(this.outDir, 'shots'),
      diff: path.join(this.outDir, 'diff'),
      baseline: path.join(this.outDir, 'baseline'),
    };
  }

  prepare() {
    const d = this.dirs();
    // Only folders screensweep itself generates are cleared; the baseline is never touched here.
    for (const k of ['current', 'shots', 'diff']) fs.rmSync(d[k], { recursive: true, force: true });
    for (const k of ['current', 'shots']) fs.mkdirSync(d[k], { recursive: true });
  }

  url(route) {
    return `${this.baseUrl}${route}`;
  }

  addIssues(list, { screen, path: p, state, png, scale }) {
    for (const issue of list) {
      const full = { ...issue, screen, path: p, state: state.id };
      if (ignored(full, this.config.ignore)) continue;
      full.fingerprint = fingerprint(full);
      // The same problem seen from a route visit and from a flow: keep one, preferring the route's
      // label so the report does not depend on which job happened to finish first.
      const dup = this.issues.findIndex((x) => x.fingerprint === full.fingerprint);
      if (dup >= 0) {
        if (!(this.issues[dup].screen.startsWith('flow:') && !screen.startsWith('flow:'))) continue;
        this.issues.splice(dup, 1);
      }
      if (png && issue.rect && issue.rect.w > 0 && issue.rect.h > 0) {
        const file = path.join(this.dirs().shots, `${String(++this.cropCount).padStart(3, '0')}-${slug(p)}-${state.key}-${issue.check}.png`);
        try {
          writePng(file, cropWithBox(png, issue.rect, { scale }));
          full.crop = file;
        } catch {
          /* rect outside the image: no crop */
        }
      }
      delete full.rect;
      this.issues.push(full);
    }
  }

  identitySet(state) {
    if (!this.checkedIdentities.has(state.id)) this.checkedIdentities.set(state.id, new Set());
    return this.checkedIdentities.get(state.id);
  }

  /** Snapshot + screenshot + layout checks for whatever is on screen now. */
  /** Look at a route's screen now; its checks run after all jobs (see run()). */
  async checkScreen(page, state, opts) {
    const cap = await this.inspectScreen(page, state, opts);
    this.captured.push(cap);
    return cap.snap;
  }

  /** Wait while a flow is about to tap something in a toast (at most 5 s), so it gets the machine to itself. */
  async calm() {
    const end = Date.now() + 5000;
    while (this.urgent > 0 && Date.now() < end) await sleep(25);
  }

  /**
   * Capture the screen: the in-page snapshot, the screenshot and the visible text. Only what needs the page is
   * done here; decoding the screenshot and running the checks (CPU work in this process, which would hold up
   * every other job's next browser call, such as a flow's tap on a toast's Undo) wait until all jobs are done
   * (analyse()).
   */
  async inspectScreen(page, state, { screen, route, extraIssues = [], visualDiff = false }) {
    await this.calm();
    const snap = await this.driver.snapshot(page);
    const buf = await this.driver.screenshot(page);
    const file = path.join(this.dirs().current, `${slug(screen)}__${state.key}.png`);
    // The visible text at check time, so other tools can verify "text X was visible" from report.json alone.
    const parts = await this.driver.identityParts(page).catch(() => ({ texts: [] }));
    return { snap, buf, file, extraIssues, visualDiff, screen, path: route ?? snap.path, state, texts: parts.texts };
  }

  /** A flow step's bookkeeping from the page in one call where the driver can (see readStep in inpage.js). */
  async stepState(page, opts = {}) {
    const d = this.driver;
    if (d.stepState) return d.stepState(page, opts);
    const out = { now: await d.now(page), changes: null, docId: null, lastInput: 0, loadAt: null };
    if (opts.identity) Object.assign(out, await d.identityParts(page));
    if (opts.timeline) out.log = (await d.timeline(page)).log;
    return out;
  }

  /** Run the layout checks on a captured screen (no browser calls). */
  analyse(cap) {
    const png = readPng(cap.buf);
    const { issues, notes } = runLayoutChecks(cap.snap, this.config, { png, scale: this.config.deviceScaleFactor });
    const all = [...cap.extraIssues, ...issues];
    if (cap.visualDiff && this.on('visual-diff')) {
      const vd = this.visualDiff(png, cap.file);
      if (vd) all.push(vd);
    }
    return { ...cap, png, issues: all, notes };
  }

  /** Record a looked-at screen: its screenshot, notes, issues and visible text. */
  commitScreen(r) {
    fs.writeFileSync(r.file, r.buf);
    for (const n of r.notes) this.notes.push(`${r.screen} [${r.state.id}] ${n}`);
    this.addIssues(r.issues, { screen: r.screen, path: r.path, state: r.state, png: r.png, scale: this.config.deviceScaleFactor });
    this.screens.push({ screen: r.screen, path: r.path, state: r.state.id, screenshot: r.file, visibleText: r.texts });
  }

  visualDiff(png, file) {
    const base = path.join(this.dirs().baseline, path.basename(file));
    if (!fs.existsSync(base)) return null;
    const d = diffPngs(readPng(base), png, { threshold: this.config.visualDiff.threshold });
    if (d.sizeChanged) {
      return {
        check: 'visual-diff',
        severity: 'medium',
        message: `Screenshot size changed from ${d.from.join('×')} to ${d.to.join('×')} px compared with the baseline.`,
        selector: null,
        text: null,
        rect: null,
        key: 'visual|size',
        baseline: base,
        fix: 'If this change is intended, accept it with `screensweep baseline`; otherwise find what changed the page height.',
      };
    }
    if (d.ratio <= this.config.visualDiff.maxDiffRatio) return null;
    const diffFile = path.join(this.dirs().diff, path.basename(file));
    writePng(diffFile, d.diffPng);
    const b = diffBounds(d.diffPng);
    const s = this.config.deviceScaleFactor;
    return {
      check: 'visual-diff',
      severity: 'medium',
      message: `${(d.ratio * 100).toFixed(2)}% of pixels differ from the baseline (limit ${(this.config.visualDiff.maxDiffRatio * 100).toFixed(2)}%).`,
      selector: null,
      text: null,
      rect: b ? { x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s } : null,
      key: 'visual|pixels',
      baseline: base,
      diff: diffFile,
      fix: `Compare ${path.basename(file)} with the baseline (diff image: ${diffFile}). If the change is intended, run \`screensweep baseline\`; if not, revert the visual change.`,
    };
  }

  flicker(entries, kind, end, feedback = [], prior = null) {
    const found = analyseFlicker(entries, { kind, ignore: this.ignoreRe, maxFlashMs: this.config.flicker.maxFlashMs, revertAfterMs: this.config.flicker.revertAfterMs, end, feedback, prior });
    return found.filter((i) => this.on(i.check));
  }

  async visitRoute(page, state, route, withBurst) {
    const d = this.driver;
    d.takeEvents(page);
    const start = Date.now();
    let status = null;
    let loadError = null;
    await this.calm();
    try {
      status = await d.goto(page, this.url(route));
    } catch (e) {
      loadError = e.message.split('\n')[0];
    }
    // The on-load burst is timed from the load event, so a slow load (a busy machine) does not eat into it.
    const loaded = Date.now();
    const st = await d.settle(page, { since: start });
    // ...and it ends there too: what happens after the burst is not looked at, however long settling took or
    // however late the timeline is read on a busy machine, so the window is the same length every time.
    const burstEnd = loaded + this.config.burst.duration;
    if (st.busy) {
      this.notes.push(`${route} [${state.id}] was checked while still loading: ${st.busy} was still showing after ${this.config.settle.timeout} ms (raise settle.timeout if it needs longer)`);
    }
    if (withBurst) {
      const left = this.config.burst.duration - (Date.now() - loaded);
      if (left > 0) await sleep(left);
    }
    const extra = [];
    const events = d.takeEvents(page);
    if (loadError || (status && status >= 400)) {
      events.unshift({ type: 'load', text: loadError ? `Page failed to load: ${loadError}` : `Page returned HTTP ${status}` });
    }
    if (this.on('console-error')) extra.push(...consoleIssues(events));
    let candidates = [];
    if (withBurst) {
      const tl = await d.timeline(page);
      candidates = this.flicker(upTo(tl.log, burstEnd), 'load', burstEnd);
    }
    const snap = await this.checkScreen(page, state, { screen: route, route, extraIssues: extra, visualDiff: true });
    const parts = await d.identityParts(page);
    // Which screens count as "already checked" goes by the text on the screen (see seenIdentity).
    this.identitySet(state).add(seenIdentity(parts));
    if (candidates.length) {
      // Timing checks are confirmed by loading the screen a second time; one-off sightings are only "low".
      const again = await this.loadTimeline(page, route);
      const seen = new Set(this.flicker(again, 'load', again.length ? again[again.length - 1].t : Date.now()).map((i) => `${i.check}|${i.key}`));
      this.addIssues(confirmIssues(candidates, seen, 'loading the screen a second time'), { screen: route, path: route, state, png: null, scale: 1 });
    }
    return snap;
  }

  /** Load a route again and return its text timeline after the on-load burst. */
  async loadTimeline(page, route) {
    const d = this.driver;
    const start = Date.now();
    try {
      await d.goto(page, this.url(route));
    } catch {
      return [];
    }
    const loaded = Date.now();
    await d.settle(page, { since: start });
    const burstEnd = loaded + this.config.burst.duration;
    const left = this.config.burst.duration - (Date.now() - loaded);
    if (left > 0) await sleep(left);
    d.takeEvents(page);
    return upTo((await d.timeline(page)).log, burstEnd);
  }

  async sweepState(state, index) {
    const d = this.driver;
    const context = await d.newContext(state);
    try {
      const page = await d.newPage(context);
      const burst = this.config.burst.onLoad === 'all' || (this.config.burst.onLoad === 'first' && index === 0);
      for (const route of this.routes) {
        this.log(`  ${state.id}  ${route}`);
        await this.visitRoute(page, state, route, burst);
      }
    } finally {
      await context.close().catch(() => {});
    }
  }

  flowStates() {
    const fs_ = this.config.flowStates;
    if (fs_ === 'all') return this.states;
    if (Array.isArray(fs_)) return this.states.filter((s) => fs_.includes(s.id));
    return this.states.slice(0, 1);
  }

  /** Run a flow; timing-based findings (flicker, revert, dead-loop) are confirmed by running it again. */
  async runFlow(flow, state) {
    const first = await this.runFlowOnce(flow, state, { confirm: false });
    const timing = first.filter(([it]) => CONFIRMED_CHECKS.has(it.check));
    let seen = new Set();
    if (timing.length) {
      // Replay only as far as needed: one step past the last timing finding (a loop is judged on the next step).
      const until = Math.max(...timing.map(([, , i]) => i)) + 1;
      const second = await this.runFlowOnce(flow, state, { confirm: true, until });
      seen = new Set(second.map(([it]) => `${it.check}|${it.key}`));
    }
    const screenKey = `flow:${flow.name}`;
    for (const [it, p] of first) {
      const [confirmed] = confirmIssues([it], seen, 'running the flow a second time');
      this.addIssues([confirmed], { screen: screenKey, path: p, state, png: null, scale: 1 });
    }
  }

  async runFlowOnce(flow, state, { confirm, until = Infinity }) {
    const d = this.driver;
    const c = this.config;
    const context = await d.newContext(state);
    const page = await d.newPage(context);
    const label = (i) => `flow "${flow.name}" step ${i + 1}`;
    const history = []; // {i, identity, path}
    const watched = []; // {i, step, path}
    const screenKey = `flow:${flow.name}`;
    let aborted = false;
    let prevMark = null;
    let lastLoop = null;
    let lastAction = null; // the most recent tap/type/goto/reload, for timing messages
    const flowIssues = []; // [issue, path]
    const revertedTexts = new Map(); // lower-cased text -> revert issue already reported in this flow
    const revertedAt = new Set(); // step indexes where a revert was found
    const looked = new Set(); // screen identities already looked at in this run of the flow
    let stepIndex = 0;
    // A tap on something in a toast or other live region (an Undo) coming up next, with only expects before it:
    // the flow is in a hurry until that tap is done (`hurry` is its step). Screens are not captured in between
    // (a capture takes seconds on a busy machine and would let the toast time out), the watch check just
    // before the tap is skipped, and other jobs hold back their own captures (calm()).
    let hurry = -1;
    let holding = false;
    const release = () => {
      if (holding) this.urgent--;
      holding = false;
      hurry = -1;
    };
    const tapAhead = (i, log) => {
      let j = i + 1;
      while (j < flow.steps.length && flow.steps[j].kind === 'expect') j++;
      const next = flow.steps[j];
      if (!next || next.kind !== 'tap') return -1;
      const want = next.target.text ?? next.target.label ?? next.target.name;
      const last = log && log.length ? log[log.length - 1] : null;
      if (!want || !last) return -1;
      return (last.live || []).some((t) => textMatches({ text: want, match: 'substring' }, t)) ? j : -1;
    };
    const push = (list, p) => {
      for (const it of list) flowIssues.push([it, p, stepIndex]);
    };
    // Does an expectation that passed still hold? If not, report a revert on the step that expected it.
    // `before`: the index of the action about to run, when checked just before it.
    const judgeWatch = async (item, before) => {
      const vis = await d.visibility(page, item.step.target);
      const still = vis.visible === item.step.visible || vis.onlyTapped;
      if (still) return false;
      if (!this.on('revert')) return true;
      const when = await this.changeTime(page, item.step.target, item.shownAt);
      const act = item.sinceAction;
      const sinceAction = act ? ` (${Math.round((when - act.mark) / 100) / 10} s after ${label(act.i)}, ${describeStep(flow.steps[act.i])})` : '';
      const revertIssue = {
        check: 'revert',
        severity: 'high',
        message: `${describeTarget(item.step.target)} was ${item.step.visible ? 'showing' : 'hidden'} at ${label(item.i)}, but ${item.step.visible ? 'disappeared' : 'came back'}${sinceAction}${before !== null ? `, before ${label(before)} (${describeStep(flow.steps[before])})` : ''}.`,
        selector: null,
        text: item.step.target.text ?? item.step.target.testID ?? null,
        rect: null,
        key: `revert|${flow.name}|${item.i}`,
        fix: `Something overwrites the new value after it is shown (a stale fetch, a cache or an effect re-running with old data). Make the saved value the source of truth so ${describeTarget(item.step.target)} stays ${item.step.visible ? 'visible' : 'hidden'}.`,
      };
      flowIssues.push([revertIssue, item.path, item.i]);
      revertedAt.add(item.i);
      if (item.step.target.text && item.step.visible) revertedTexts.set(item.step.target.text.toLowerCase(), revertIssue);
      return true;
    };
    try {
      for (let i = 0; i < flow.steps.length && i <= until && !aborted; i++) {
        const step = flow.steps[i];
        stepIndex = i;
        this.log(`  ${state.id}  ${label(i)}: ${describeStep(step)}`);
        // A user action may legitimately change what is on screen, so earlier expectations stop being watched.
        // Only reload, wait and expect steps keep them (that is how "saved, then lost on reload" is caught).
        if (step.kind === 'tap' || step.kind === 'type' || step.kind === 'goto') {
          // An expectation still in its watch window is checked once more before the action changes the screen.
          if (i !== hurry) for (const item of watched) if (item.background && item.until > Date.now()) await judgeWatch(item, i).catch(() => false);
          watched.length = 0;
        }
        // One round trip for the screen before the step, its DOM change count and the page clock.
        const s0 = await this.stepState(page, { identity: true }).catch(() => ({ path: '', texts: [], docId: null, now: Date.now(), changes: null }));
        const before = s0;
        const beforeId = screenIdentity(before.path, before.texts);
        const changesBefore = step.kind === 'tap' && s0.changes !== null ? { changes: s0.changes, docId: s0.docId, path: s0.path } : null;
        const mark = s0.now;
        d.takeEvents(page);
        let failure = null;
        let isLoad = false;
        let attempts = 0;
        let actedAt = null;
        let start = mark; // when the action reached the page
        const act = async () => {
          switch (step.kind) {
            case 'goto':
              isLoad = true;
              await d.goto(page, this.url(step.route));
              break;
            case 'reload':
              isLoad = true;
              await page.reload({ waitUntil: 'load' });
              break;
            case 'tap': {
              const loc = await d.waitForTarget(page, step.target, c.stepTimeout, { prep: true });
              if (!loc) throw new FlowError(`could not find ${describeTarget(step.target)} to tap${hiddenNote(page)}`, true);
              const found = page.__ss.lastLocate;
              try {
                await d.tap(page, loc, c.stepTimeout);
              } catch (e) {
                // Playwright scrolls the target into view first: if the hit test before the tap saw nothing on
                // top of it, look again now, so the message can say whether what covers it is visible.
                const cover = found && found.coveredBy ? found : { ...(found || {}), coveredBy: await d.coverOf(loc).catch(() => null) };
                throw tapError(e, step.target, cover);
              }
              break;
            }
            case 'type': {
              const loc = await d.waitForTarget(page, step.target, c.stepTimeout);
              if (!loc) throw new FlowError(`could not find the field ${describeTarget(step.target)}${hiddenNote(page)}`, true);
              await loc.fill(step.text, { timeout: c.stepTimeout });
              break;
            }
            case 'wait':
              await sleep(step.ms);
              break;
            case 'expect':
              break;
          }
        };
        try {
          try {
            await act();
          } finally {
            if (i === hurry) release(); // the tap is done: other jobs may capture again
          }
          actedAt = Date.now();
          attempts = 1;
          if (step.kind !== 'wait' && step.kind !== 'expect') {
            await d.settle(page);
            if (step.kind === 'tap' || step.kind === 'type') {
              // Time the window from when the page actually got the input (by its own clock), not from when the
              // tool started looking for the target: on a busy machine that alone can take most of the window.
              // A tap that opened a new document is a page load: watch it for burst.duration from its load event.
              const s1 = await this.stepState(page).catch(() => null);
              if (s1 && s1.docId === before.docId && s1.lastInput > mark && s1.lastInput <= actedAt + 50) start = s1.lastInput;
              else if (s1 && step.kind === 'tap' && before.docId && s1.docId !== before.docId && s1.loadAt && s1.loadAt > start) start = s1.loadAt;
            }
            // After a goto/reload, time the burst from the load event (a slow load must not eat into it).
            await sleep(Math.max(0, c.burst.duration - (Date.now() - (isLoad ? actedAt : start))));
          }
          if (step.kind === 'tap' && step.navigates && !this.navigatedAway(page, mark, before.path)) {
            // Dead tap: the screen did not change and nothing navigated. Try again (up to deadLoop.attempts taps in total).
            for (; attempts < c.deadLoop.attempts; attempts++) {
              const now = await d.identityParts(page);
              if (screenIdentity(now.path, now.texts) !== beforeId) break;
              await act();
              await d.settle(page);
              await sleep(c.burst.duration);
            }
          }
          if (step.kind === 'expect') {
            let ok = await this.waitExpect(page, step, c.expectTimeout);
            // Not visible only because the text is the tapped control's own label from before the tap.
            let offScreenSeen = false;
            const vis0 = !ok && step.visible ? await d.visibility(page, step.target) : null;
            const onlyTapped = Boolean(vis0 && vis0.onlyTapped);
            // A transient message (toast, "Copied!") counts if it showed up at any point since the action that
            // triggered it (the last tap, type, goto or reload; waits and expects in between do not move that
            // back), including inside role="status"/"alert" and aria-live regions, where accessible toasts live.
            const since = lastAction ? lastAction.mark : prevMark;
            if (!ok && step.transient && step.visible && step.target.text && since !== null) {
              const tl0 = await d.timeline(page).catch(() => ({ log: [] }));
              // Shown means on the screen: text whose block lies entirely outside it (a toast parked below the
              // screen by a transform) never counts.
              const win = windowEntries(tl0.log, since).filter((e) => e.t >= since);
              ok = win.some((e) => [...onScreenTexts(e), ...(e.live || [])].some((t) => textMatches(step.target, t)));
              // In the page at some point, but never on the screen (a toast left parked below it).
              if (!ok && win.some((e) => [...e.texts, ...(e.liveOff || [])].some((t) => textMatches(step.target, t)))) offScreenSeen = true;
            }
            if (!ok) {
              failure = new FlowError(
                `expected ${describeTarget(step.target)} to be ${step.visible ? 'visible' : 'hidden'}, but it ${step.visible ? 'never appeared' : 'is visible'} (waited ${c.expectTimeout} ms)${(vis0 && vis0.offScreen) || offScreenSeen ? `; it ${vis0 && vis0.offScreen ? 'is' : 'was'} in the page but not on the screen (placed off it, clipped away or covered)` : ''}`,
                false,
              );
              failure.onlyTapped = onlyTapped;
              if ((vis0 && vis0.offScreen) || offScreenSeen) failure.fix = (where) => `${describeTarget(step.target)} is rendered on ${where} but never comes on screen: check its position and the transform or class that should bring it into view (a toast left parked below the screen, a class name that does not match the CSS).`;
            } else if (!step.transient) {
              const p = (await d.identityParts(page)).path;
              const shownAt = Date.now();
              const item = { i, step, path: p, shownAt, until: shownAt + (step.watch ?? c.burst.duration), sinceAction: lastAction };
              if (step.watch != null) {
                // An explicit `watch`: hold the flow here for that long, then check the expectation still holds.
                await sleep(step.watch);
                if (!(await judgeWatch(item, null))) watched.push(item);
              } else {
                // By default the flow goes on at once (a toast's Undo must not time out while we wait); the
                // expectation is watched in the background until burst.duration has passed: it is checked after
                // every later step, and once more just before the next tap, type or goto.
                item.background = true;
                watched.push(item);
              }
            }
          }
        } catch (e) {
          failure = e instanceof FlowError ? e : new FlowError(e.message.split('\n')[0], true);
        }

        // The timing window of this step: an action's burst is exactly burst.duration long (from the load event
        // after a goto/reload, else from the action), however long settling took; an expect or wait step's
        // window is the step itself. Nothing later is looked at, so a busy machine does not widen it.
        const stepDone = Date.now();
        const acting = step.kind !== 'expect' && step.kind !== 'wait';
        const windowEnd = acting && actedAt !== null ? Math.min(stepDone, (isLoad ? actedAt : start) + c.burst.duration) : stepDone;
        // One round trip for the screen after the step, the timeline and the DOM change count.
        const after = await this.stepState(page, { identity: true, timeline: true }).catch(() => ({ path: before.path, texts: [], docId: null, log: [], changes: null }));
        const afterId = screenIdentity(after.path, after.texts);
        const events = d.takeEvents(page);
        const tl = { log: after.log || [] };
        const sameDoc = after.docId === before.docId;
        const entries = upTo(windowEntries(tl.log, sameDoc ? mark : 0), windowEnd);
        const feedback = step.kind === 'tap' && page.__ss.lastTappedText ? [page.__ss.lastTappedText] : [];
        // How the window is judged:
        // - a goto/reload, or a tap that opened a new document: a page load;
        // - a tap or type on the same page: an action, whose result may be undone (revert);
        // - an expect or wait: still the last action's window if it acted on this same page, otherwise idle
        //   (the screen changing by itself is not an action being undone).
        // `prior` is the text this screen already showed before the action: a value it keeps cycling through
        // by itself (a "typing…" status) coming back afterwards is not the action being undone.
        let kind;
        let prior = null;
        if (isLoad || !sameDoc) kind = 'load';
        else if (acting) {
          kind = 'action';
          prior = priorTexts(tl.log, mark);
        } else if (lastAction && lastAction.docId === after.docId && !lastAction.load) {
          kind = 'action';
          prior = priorTexts(tl.log, lastAction.mark);
        } else kind = 'idle';
        const stepIssues = [...this.flicker(entries, kind, windowEnd, feedback, prior)];
        // A tap after which nothing in the page changed at all (no text, element or attribute), and that went nowhere.
        let tapNoChange = false;
        if (step.kind === 'tap' && !failure && changesBefore && !page.__ss.lastTappedNative) {
          const ch = after.changes !== null ? after : null;
          tapNoChange = Boolean(ch && ch.docId === changesBefore.docId && ch.path === changesBefore.path && ch.changes === changesBefore.changes && !this.navigatedAway(page, mark, before.path));
        }
        if (this.on('console-error')) stepIssues.push(...consoleIssues(events));

        const via = this.navigatedAway(page, mark, before.path);
        const loopsBefore = stepIssues.length;
        if (step.kind === 'tap' && step.navigates && !failure && afterId === beforeId && via && this.on('dead-loop')) {
          stepIssues.push({
            check: 'dead-loop',
            severity: 'medium',
            message: `Tapping ${describeTarget(step.target)} (${label(i)}) went to ${via.join(' → ')} and was sent straight back to ${after.path}: a redirect loop.`,
            selector: null,
            text: step.target.text ?? null,
            rect: null,
            key: `redirectloop|${flow.name}|${i}`,
            fix:
              via.length > 1
                ? `The tap itself works. Check the redirect logic along ${via.join(' → ')}: start with ${via[0]}, the first screen that sent the user on instead of showing the result (a guard reading the wrong state, an effect or a location.replace), then ${via.slice(1).join(', ')}.`
                : `The tap itself works. Check the navigation or redirect logic on ${via[0]} (a guard, effect or location.replace that sends the user back to ${after.path}); show the result there or navigate to the intended screen instead.`,
          });
        } else if (step.kind === 'tap' && step.navigates && !failure && afterId === beforeId && this.on('dead-loop')) {
          stepIssues.push({
            check: 'dead-loop',
            severity: 'medium',
            message: `Tapping ${describeTarget(step.target)} (${label(i)}) did nothing: the screen was unchanged after ${attempts} tap${attempts === 1 ? '' : 's'}.`,
            selector: null,
            text: step.target.text ?? null,
            rect: null,
            key: `deadtap|${flow.name}|${i}`,
            fix: `Wire up ${describeTarget(step.target)} so it navigates (check its onPress handler and the route it pushes).`,
          });
        }

        if (stepIssues.length > loopsBefore) lastLoop = { i, issue: stepIssues[stepIssues.length - 1] };
        // A step that fails right after a dead tap or redirect loop fails because of it: say so once, on the loop.
        if (failure && lastLoop && lastLoop.i === i - 1) {
          lastLoop.issue.message += ` As a result, ${label(i)} (${describeStep(step)}) failed: ${failure.message}.`;
          lastLoop.issue.severity = 'high'; // an explicit expectation failed because of it
          failure = null;
        }

        // Watched expectations must still hold while we stay on the same path (this is what catches reverts after reload).
        for (let w = watched.length - 1; w >= 0; w--) {
          const item = watched[w];
          if (item.i === i) continue;
          if (after.path !== item.path) {
            watched.splice(w, 1);
            continue;
          }
          const vis = await d.visibility(page, item.step.target);
          const still = vis.visible === item.step.visible || vis.onlyTapped;
          if (!still) {
            watched.splice(w, 1);
            if (this.on('revert')) {
              const t = item.step.target.text;
              revertedAt.add(i);
              const when = step.kind === 'reload' ? null : await this.changeTime(page, item.step.target, mark);
              const timing = when && lastAction ? `, about ${Math.round((when - lastAction.mark) / 100) / 10} s after ${label(lastAction.i)} (${describeStep(flow.steps[lastAction.i])})` : '';
              const revertIssue = {
                check: 'revert',
                severity: 'high',
                message: `${describeTarget(item.step.target)} was ${item.step.visible ? 'showing' : 'hidden'} at ${label(item.i)}, but ${item.step.visible ? 'is gone' : 'is back'} after ${label(i)} (${describeStep(step)})${timing}.`,
                selector: null,
                text: item.step.target.text ?? item.step.target.testID ?? null,
                rect: null,
                key: `revert|${flow.name}|${item.i}`,
                fix:
                  step.kind === 'reload'
                    ? `Persist the new value (storage or server) and read it back on load, so ${describeTarget(item.step.target)} survives a reload.`
                    : `Stop the later update from overwriting the value shown at ${label(item.i)}.`,
              };
              stepIssues.push(revertIssue);
              if (t && item.step.visible) revertedTexts.set(t.toLowerCase(), revertIssue);
            }
          }
        }

        // Still missing after we already reported it reverted: same problem, say so on the existing issue.
        if (failure && step.kind === 'expect' && step.visible && step.target.text && revertedTexts.has(step.target.text.toLowerCase())) {
          const it = revertedTexts.get(step.target.text.toLowerCase());
          it.message += ` It was still missing at ${label(i)} (after ${describeStep(flow.steps[i - 1])}).`;
          failure = null;
        }
        // An expected text that showed up right after the previous action but is gone now: a revert, not a plain failure.
        if (failure && step.kind === 'expect' && step.visible && step.target.text && prevMark !== null && this.on('revert')) {
          const needle = step.target.text.toLowerCase();
          // The tapped control's own text from before the tap is not a sighting of the result.
          const own = new Set(page.__ss.lastTappedBefore || []);
          const has = (e) => onScreenTexts(e).some((t) => textMatches(step.target, t) && !own.has(t.replace(/\s+/g, ' ').trim()));
          const win = windowEntries(tl.log, prevMark);
          const beforeHad = win.length && win[0].t < prevMark && has(win[0]);
          const seenAfter = win.some((e) => e.t >= prevMark && has(e));
          if (!beforeHad && seenAfter) {
            const prev = flow.steps[i - 1];
            const revertIssue = {
              check: 'revert',
              severity: 'high',
              message: `"${step.target.text}" appeared after ${label(i - 1)} (${describeStep(prev)}) but was gone again by ${label(i)}: the value reverted.`,
              selector: null,
              text: step.target.text,
              rect: null,
              key: `revert|${flow.name}|${i}`,
              fix: `Something overwrites "${step.target.text}" shortly after it is shown (a stale fetch, cache or effect re-running with the old value). Make the saved value the source of truth so it stays.`,
            };
            stepIssues.push(revertIssue);
            revertedTexts.set(needle, revertIssue);
            // The same event also looks like a short flash; report it once, as the revert.
            for (let k = flowIssues.length - 1; k >= 0; k--) {
              const [it] = flowIssues[k];
              const timelineOnly = it.check === 'flicker' || (it.check === 'revert' && String(it.key).startsWith('revert-timeline|'));
              if (timelineOnly && String(it.text).toLowerCase().includes(needle)) flowIssues.splice(k, 1);
            }
            failure = null;
          }
        }

        // The expected text is there, but only as the label the tapped control already had: the expect
        // cannot tell anything from it. Say so (low), never as a revert or a failed step.
        if (failure && failure.onlyTapped && this.on('flow')) {
          stepIssues.push({
            check: 'flow',
            severity: 'low',
            message: `${label(i)} (${describeStep(step)}) cannot be checked: ${describeTarget(step.target)} only shows on the control tapped at the step before, which already showed it before the tap, so it is not evidence that the tap worked.`,
            selector: null,
            text: step.target.text ?? null,
            rect: null,
            key: `onlytapped|${flow.name}|${i}`,
            fix: `Update the flow: expect something the tap should change elsewhere on screen, or check the control itself with a role or testID target, e.g. {"expect": {"role": "button", "name": "${page.__ss.lastTappedText || step.target.text}"}}.`,
          });
          failure = null;
        }

        if (failure) {
          // Back on a screen we already saw, and now the flow is stuck: that is a loop, not just a failed step.
          const lastChange = [...history].reverse().find((h) => h.identity !== afterId);
          const earlier = history.find((h) => h.identity === afterId);
          const loopStep = [...history].reverse().find((h, k, arr) => h.identity === afterId && arr[k + 1] && arr[k + 1].identity !== afterId);
          // Only a real round trip counts: some screen in between must have been on another URL.
          const wentElsewhere = earlier && history.some((h) => h.i > earlier.i && h.path !== after.path);
          if (earlier && lastChange && lastChange.i > earlier.i && wentElsewhere && !revertedAt.has(i) && this.on('dead-loop')) {
            const via = loopStep ?? history[history.length - 1];
            stepIssues.push({
              check: 'dead-loop',
              severity: 'high',
              message: `Flow loops: after ${label(via.i)} (${describeStep(flow.steps[via.i])}) the app is back on the same screen as ${label(earlier.i)} (${after.path}), so ${label(i)} failed: ${failure.message}.`,
              selector: null,
              text: null,
              rect: null,
              key: `loop|${flow.name}|${earlier.i}`,
              fix: `${describeStep(flow.steps[via.i])} should move the user forward; check where its handler navigates (it returns to ${after.path}) and that the success state is saved before navigating.`,
            });
          } else if (this.on('flow')) {
            // The last action was a tap that changed nothing, with only expects and waits since: say so.
            const dead = step.kind === 'expect' && lastAction && lastAction.noChange && flow.steps.slice(lastAction.i + 1, i).every((x) => x.kind === 'expect' || x.kind === 'wait') ? lastAction : null;
            const tapped = dead ? describeTarget(flow.steps[dead.i].target) : null;
            stepIssues.push({
              check: 'flow',
              severity: 'high',
              message: `${label(i)} (${describeStep(step)}) failed: ${failure.message.replace(/[.\s]+$/, '')}.${dead ? ` Tapping ${tapped} at ${label(dead.i)} changed nothing on the screen: no text, element or attribute changed after the tap.` : ''}${failure.abort ? ' The rest of the flow was skipped.' : ''}`,
              selector: null,
              text: null,
              rect: null,
              key: `step|${flow.name}|${i}`,
              fix:
                failure.fix?.(after.path) ??
                (dead
                  ? `Tapping ${tapped} changed nothing, so its handler probably never ran: check that the onPress/onClick handler is attached to that element (not to an id, ref or selector that does not match it, nor bound before the element was rendered) and that it does not return early. Then ${describeTarget(step.target)} should ${step.visible ? 'show' : 'go away'} on ${after.path}.`
                  : step.kind === 'expect'
                  ? `Make the screen at ${after.path} ${step.visible ? 'show' : 'hide'} ${describeTarget(step.target)} at this point in the flow, or update the flow if the expectation is out of date.`
                  : `Make ${describeTarget(step.target ?? {})} reachable on ${after.path}, or update the flow if the UI changed on purpose.`),
            });
          }
          if (failure.abort) aborted = true;
        }

        history.push({ i, identity: afterId, path: after.path });
        // Every new screen this flow reaches is looked at; which of them get reported is decided after all
        // jobs have finished (run()), in a fixed order, so it does not depend on which job finished first.
        const seenId = seenIdentity(after);
        if (i === hurry) release();
        else if (hurry < 0 && !aborted) {
          hurry = tapAhead(i, after.log);
          if (hurry >= 0 && !holding) {
            holding = true;
            this.urgent++;
            if (!confirm) this.notes.push(`${screenKey} [${state.id}] steps ${i + 1} to ${hurry} were not checked for layout, so that ${describeTarget(flow.steps[hurry].target)} in a toast or status message could be tapped straight away`);
          }
        }
        if (!confirm && !looked.has(seenId) && hurry < 0) {
          looked.add(seenId);
          const r = await this.inspectScreen(page, state, { screen: `${screenKey} step ${i + 1}`, route: after.path, extraIssues: [] }).catch(() => null);
          if (r) this.flowScreens.push({ order: [this.config.flows.indexOf(flow), this.states.indexOf(state), i], identity: seenId, result: r });
        }
        push(stepIssues, after.path);
        prevMark = mark;
        if (acting) lastAction = { i, mark, noChange: tapNoChange, docId: after.docId, load: isLoad || !sameDoc };
      }
      // The flow ended while an expectation was still in its watch window: wait out the window, then check it.
      const open = aborted ? [] : watched.filter((w) => w.background && w.until > Date.now());
      if (open.length) {
        await sleep(Math.max(...open.map((w) => w.until)) - Date.now());
        const now = await d.identityParts(page).catch(() => null);
        for (const item of open) if (now && now.path === item.path) await judgeWatch(item, null).catch(() => false);
      }
    } finally {
      release();
      await context.close().catch(() => {});
    }
    return flowIssues;
  }

  /** When did the target's text stop (or start) showing, according to the timeline? Falls back to now. */
  async changeTime(page, target, since) {
    if (!target.text) return Date.now();
    const tl = await this.driver.timeline(page).catch(() => ({ log: [] }));
    let seen = false;
    for (const e of windowEntries(tl.log, since)) {
      const has = e.texts.some((t) => textMatches(target, t));
      if (has) seen = true;
      else if (seen && e.t >= since) return e.t;
    }
    return Date.now();
  }

  /** Paths the main frame navigated to since `since` other than `home` (in order, without repeats), or null. */
  navigatedAway(page, since, home) {
    const paths = [];
    for (const n of page.__ss.navs || []) {
      if (n.t < since) continue;
      let p;
      try {
        const u = new URL(n.url);
        p = u.pathname + u.search + u.hash;
      } catch {
        continue;
      }
      if (p !== home && paths[paths.length - 1] !== p) paths.push(p);
    }
    return paths.length ? paths : null;
  }

  async waitExpect(page, step, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      if ((await this.driver.isVisible(page, step.target)) === step.visible) return true;
      if (Date.now() > end) return false;
      await sleep(40);
    }
  }

  async run() {
    this.prepare();
    const started = Date.now();
    const flowStates = this.flowStates();
    // Two queues side by side: route sweeps (CPU-bound) and flows (mostly waiting through bursts).
    const stateJobs = this.states.map((s, i) => () => this.sweepState(s, i));
    const flowJobs = flowStates.flatMap((state) => this.config.flows.map((f) => () => this.runFlow(f, state)));
    await Promise.all([pool(stateJobs, this.config.concurrency, (job) => job()), pool(flowJobs, this.config.concurrency, (job) => job())]);
    // Route screens, in a fixed order (state, then route), checked now that no job needs the event loop.
    const at = (c) => [this.states.indexOf(c.state), this.routes.indexOf(c.path)];
    for (const c of this.captured.sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1])) this.commitScreen(this.analyse(c));
    this.captured = [];
    // Flow screens: report each screen not already checked as a route (or by an earlier flow, in config order).
    const cmp = (a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2];
    for (const f of this.flowScreens.sort(cmp)) {
      const seen = this.identitySet(f.result.state);
      if (seen.has(f.identity)) continue;
      seen.add(f.identity);
      this.commitScreen(this.analyse(f.result));
    }
    this.flowScreens = [];
    if (this.on('content')) {
      const ordered = [...this.screens].sort((a, b) => a.screen.localeCompare(b.screen) || a.state.localeCompare(b.state));
      for (const i of contentByScheme(ordered)) {
        const { screen, path: p, state: stateId, ...rest } = i;
        this.addIssues([rest], { screen, path: p, state: this.states.find((x) => x.id === stateId), png: null, scale: 1 });
      }
    }
    return {
      screens: this.screens,
      issues: this.issues,
      notes: this.notes,
      durationMs: Date.now() - started,
      flowStates: flowStates.map((s) => s.id),
    };
  }
}

/**
 * Keep timing-based issues only if a second run saw them too (same check and key); otherwise report them
 * as low, "seen once". Other issues pass through unchanged.
 */
export function confirmIssues(candidates, seenAgain, how) {
  return candidates.map((i) => {
    if (!CONFIRMED_CHECKS.has(i.check) || seenAgain.has(`${i.check}|${i.key}`)) return i;
    return { ...i, severity: 'low', unconfirmed: true, message: `${i.message} (Seen once: not reproduced on ${how}.)` };
  });
}
export const CONFIRMED_CHECKS = new Set(['flicker', 'revert', 'dead-loop']);

/** A note for "could not find" when the target exists, but only inside inert, aria-hidden or hidden content. */
function hiddenNote(page) {
  const n = page.__ss && page.__ss.lastLocate && page.__ss.lastLocate.hidden;
  return n ? ' (the only matches are inside inert, aria-hidden or hidden content, such as an inactive tab screen, which a user cannot tap)' : '';
}

/**
 * A tap that Playwright could not perform. When something else is on top of the target (Playwright's
 * call log says "<…> intercepts pointer events", or the in-page hit test found it), name it and point
 * the fix at it rather than at the button.
 */
export function tapError(err, target, found) {
  const full = String(err && err.message ? err.message : err);
  const first = full.split('\n')[0].replace(/[.\s]+$/, '');
  const m = /(<[^\n>]+>)(?:[^\n]*?<\/[a-z0-9-]+>)?(?: from <[^\n>]+> subtree)? intercepts pointer events/i.exec(full);
  const cover = found && found.coveredBy;
  const by = m ? m[1].replace(/\s*\/?>$/, '>') : cover ? cover.html : null;
  if (!by) return new FlowError(first, true);
  // Nothing painted on top, only the page itself: the target moved away or went (a toast that timed out or slid
  // off) between being found and being tapped.
  if (/^<(html|body)\b/i.test(by)) {
    const what0 = describeTarget(target);
    const gone = new FlowError(`${what0} moved away or went before the tap landed (nothing covers that spot but the page itself); a toast or snackbar may have timed out during the earlier steps`, true);
    gone.fix = (where) => `${what0} on ${where} was gone or had moved by the time it was tapped. If it is in a toast or snackbar, check how long it stays (screensweep taps about burst.duration plus a second or two after the action that showed it, longer on a busy machine); otherwise check what moves it away.`;
    return gone;
  }
  const notes = [];
  if (cover && cover.invisible) notes.push('it is fully transparent, so the user cannot see it');
  if (cover && cover.fixed && cover.fullScreen) notes.push('it is fixed over the whole screen');
  const what = describeTarget(target);
  // Visible (a cookie banner, a bar) or not (a leftover transparent overlay): the fixes are opposite.
  const visible = cover ? !cover.invisible : null;
  if (visible) notes.push('it is visible');
  const e = new FlowError(`${what} is covered: ${by} lies on top of it and takes the tap${notes.length ? `; ${notes.join(' and ')}` : ''}`, true);
  e.fix = (where) =>
    visible === false
      ? `Something covers ${what} on ${where}: ${by} catches the tap. Remove that element when it is not showing anything, or give it pointerEvents: 'none' / display: 'none' while it is hidden; ${what} itself is fine.`
      : visible
      ? `${by} is showing on top of ${what} on ${where} and catches the tap. Keep it from covering ${what}: move it, or reserve space for it (bottom padding equal to its height on the content under a bar pinned to the bottom), or let the user dismiss it first (and add a step that taps its close or accept button to the flow if a user would do that). ${what} itself is fine.`
      : `Something covers ${what} on ${where}: ${by} catches the tap. If it is meant to be visible (a banner, a bar), move it or reserve space so it does not cover ${what}, or let the user dismiss it first; if it is a leftover invisible overlay, remove it or give it pointerEvents: 'none' / display: 'none' while hidden. ${what} itself is fine.`;
  return e;
}

/**
 * Identity used to decide whether a screen a flow reached was already checked: path, the text on the screen
 * (not text mounted off screen: rows a virtualised list renders below the fold vary with timing), and where
 * the on-screen text blocks are, rounded to 16px (a layout that moved with the same text is a new screen).
 */
export function seenIdentity(parts) {
  const id = screenIdentity(parts.path, parts.onScreen ?? parts.texts);
  return parts.layout ? `${id}\u0002${parts.layout.join(';')}` : id;
}

/** The texts of a timeline entry whose block is at least partly on the screen. */
export function onScreenTexts(e) {
  return e.texts.filter((t, i) => {
    const b = e.boxes && e.boxes[i];
    return !b || !e.vw || (b[0] < e.vw && b[0] + b[2] > 0 && b[1] < e.vh && b[1] + b[3] > 0);
  });
}

/** Log entries up to `end` (the end of an on-load burst). */
export function upTo(log, end) {
  return log.filter((e) => e.t <= end);
}

/** Every text the screen showed before `start`, on the same document and URL as just before it. */
export function priorTexts(log, start) {
  const prior = new Set();
  let url;
  for (let k = log.length - 1; k >= 0; k--) {
    const e = log[k];
    if (e.t >= start) continue;
    if (url === undefined) url = e.url;
    if (e.url !== url) break;
    for (const t of e.texts) prior.add(t);
  }
  return prior;
}

class FlowError extends Error {
  constructor(message, abort) {
    super(message);
    this.abort = abort;
  }
}

export { truncate };
