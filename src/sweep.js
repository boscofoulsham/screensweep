// Orchestrates a sweep: every route × state, then every flow, then the report data.
//
// Two kinds of result:
// - issues: exact checks (src/checks.js, flow steps, console errors, visual diff). They have a severity and
//   decide the exit code.
// - notes: things worth a look that need a judgement about intent (src/timeline.js, layout notes). They have
//   evidence (screenshots, the timeline) and no severity, and never change the exit code.
//
// Flow timing is plain: each action is followed by settling and a fixed burst.duration wait; a tap finds
// its target and taps it within one stepTimeout; an expect polls for expectTimeout. Nothing is
// sped up or skipped for what comes next.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runLayoutChecks, consoleIssues } from './checks.js';
import { analyseFlicker, compileIgnore, windowEntries, screenIdentity, contentByScheme } from './timeline.js';
import { readPng, writePng, cropWithBox, inPicture, markOffscreen, diffPngs, diffBounds } from './visual.js';
import { describeStep, describeTarget } from './config.js';
import { textMatches } from './drivers/web.js';
import { slug, sleep, truncate } from './util.js';

export function fingerprint(item) {
  const raw = `${item.check ?? item.kind}|${item.path}|${item.state}|${item.key}`;
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
}

/** Does an `ignore` rule match this issue or note? Strings match exactly or as "*" globs; text as a substring. */
export function ignored(item, rules) {
  const glob = (pat, v) => {
    if (pat === undefined) return true;
    if (v === null || v === undefined) return false;
    const re = new RegExp(`^${String(pat).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return re.test(String(v));
  };
  const what = item.check ?? item.kind;
  const words = String(item.message ?? item.observed ?? '');
  return rules.some(
    (r) =>
      glob(r.check, what) &&
      glob(r.route, item.path) &&
      glob(r.state, item.state) &&
      glob(r.selector, item.selector) &&
      (r.text === undefined || String(item.text ?? '').includes(r.text) || words.includes(r.text)),
  );
}

async function pool(items, n, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

class FlowError extends Error {
  constructor(message, abort, fix = null) {
    super(message);
    this.abort = abort;
    this.fix = fix;
  }
}

/**
 * The message for a tap that Playwright could not complete in time, from its error. Defined in the README
 * ("When a tap fails").
 */
export function tapFailure(err, what, timeout) {
  const full = String(err && err.message ? err.message : err);
  const first = full.split('\n')[0].replace(/^[a-zA-Z.]+: /, '').replace(/[.\s]+$/, '');
  const cover = /(<[^\n>]+>)(?:[^\n]*?<\/[a-z0-9-]+>)?(?: from <[^\n>]+> subtree)? intercepts pointer events/i.exec(full);
  let reason;
  let fix = null;
  const gone = `${what} was there and then went. If it is in a toast, compare how long the toast stays with the time the flow takes to reach it (a busy machine is slower); otherwise find what removed or hid it.`;
  if (cover && !/^<(html|body)\b/i.test(cover[1])) reason = `${cover[1].replace(/\s*\/?>$/, '>')} was on top of it and would have taken the tap`;
  else if (/not attached|detached|removed from the DOM|Element is not connected/i.test(full) || cover) [reason, fix] = ['it went away before the tap landed', gone];
  else if (/outside of the viewport/i.test(full)) [reason, fix] = ['it moved off the screen before the tap landed', gone];
  else if (/element is inert/i.test(full)) [reason, fix] = ['it was closed (inert) before the tap landed', gone];
  else if (/not stable/i.test(full)) reason = 'it kept moving';
  else if (/not visible/i.test(full)) [reason, fix] = ['it stopped being visible before the tap landed', gone];
  else if (/not enabled|disabled/i.test(full)) reason = 'it is disabled';
  else reason = `Playwright: ${first}`;
  return new FlowError(`${what} was found, but the tap did not land within ${timeout} ms: ${reason}`, true, fix);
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
    this.messages = [];
    this.files = 0;
    this.captured = []; // route screens, analysed after all jobs (in a fixed order)
    this.flowScreens = []; // screens reached by flows, likewise
    this.pending = []; // notes waiting for the screen analysis (their crops need the screenshot)
    this.on = (id) => config.checks[id] !== false;
  }

  dirs() {
    return {
      current: path.join(this.outDir, 'current'),
      shots: path.join(this.outDir, 'shots'),
      diff: path.join(this.outDir, 'diff'),
      evidence: path.join(this.outDir, 'notes'),
      baseline: path.join(this.outDir, 'baseline'),
    };
  }

  prepare() {
    const d = this.dirs();
    // Only folders screensweep itself generates are cleared; the baseline is never touched here.
    for (const k of ['current', 'shots', 'diff', 'evidence']) fs.rmSync(d[k], { recursive: true, force: true });
    for (const k of ['current', 'shots', 'evidence']) fs.mkdirSync(d[k], { recursive: true });
  }

  url(route) {
    return `${this.baseUrl}${route}`;
  }

  fileName(dir, ...parts) {
    return path.join(this.dirs()[dir], `${String(++this.files).padStart(3, '0')}-${parts.map(slug).join('-')}.png`);
  }

  addIssues(list, { screen, path: p, state, png, scale }) {
    for (const issue of list) {
      const full = { ...issue, screen, path: p, state: state.id };
      if (ignored(full, this.config.ignore)) continue;
      full.fingerprint = fingerprint(full);
      // The same problem seen from a route visit and from a flow: keep one, preferring the route's label.
      const dup = this.issues.findIndex((x) => x.fingerprint === full.fingerprint);
      if (dup >= 0) {
        if (!(this.issues[dup].screen.startsWith('flow:') && !screen.startsWith('flow:'))) continue;
        this.issues.splice(dup, 1);
      }
      const pic = png && this.picture(png, issue.rect, scale);
      if (pic) {
        full.crop = this.fileName('shots', p, state.key, issue.check);
        writePng(full.crop, pic.png);
      }
      delete full.rect;
      this.issues.push(full);
    }
  }

  /** A picture that shows where `rect` is: {crop: true, png} cut around it, or the screen with an arrow. Null without a size. */
  picture(png, rect, scale) {
    if (!rect || !(rect.w >= 1 && rect.h >= 1)) return null;
    const crop = inPicture(png, rect, scale);
    return { crop, png: crop ? cropWithBox(png, rect, { scale }) : markOffscreen(png, rect, { scale }) };
  }

  /**
   * Record notes. Layout notes get a picture made from the screen's screenshot (`png`): `crop`, cut around the element
   * with a box, or `marker`, the screen with an arrow to where the element is off it. On a flow screen also the
   * whole screen before the step (`before`). Timing notes carry `shots` (the screen before, during and after): each is cropped to
   * the note's `rect` with a box, or kept whole when the note is not about one element.
   */
  addNotes(list, { screen, path: p, state, step = null, png = null, scale = 1, screenshot = null, shots = null, before = null }) {
    for (const n of list) {
      if (!this.on(n.kind)) continue;
      const full = { ...n, screen, path: p, state: state.id, step };
      if (ignored(full, this.config.ignore)) continue;
      full.fingerprint = fingerprint(full);
      const pic = png && this.picture(png, n.rect, scale);
      // The same thing again is left out, unless it was off the screen before and can be seen now (a tab's page).
      const dup = this.notes.find((x) => x.fingerprint === full.fingerprint);
      if (dup && !(dup.evidence.marker && pic?.crop && !this.notes.some((x) => x.fingerprint === full.fingerprint && x.evidence.crop))) continue;
      const evidence = { ...n.evidence };
      if (screenshot) evidence.screenshot = screenshot;
      if (before) {
        evidence.before = this.fileName('evidence', p, state.key, n.kind, 'before');
        fs.writeFileSync(evidence.before, before);
      }
      if (pic) {
        const k = pic.crop ? 'crop' : 'marker';
        evidence[k] = this.fileName('evidence', p, state.key, n.kind);
        writePng(evidence[k], pic.png);
      }
      for (const [k, value] of Object.entries(shots || {})) {
        // `during`: a screenshot taken wholly while the text in question was showing, if there is one.
        const buf = k === 'during' ? (n.span && value ? value.find((s) => s.from >= n.span[0] && s.to <= n.span[1])?.buf : null) : value;
        if (!buf) continue;
        const file = this.fileName('evidence', p, state.key, n.kind, k);
        const shot = n.rect ? this.cropShot(buf, n.rect) : null;
        if (shot) writePng(file, shot);
        else fs.writeFileSync(file, buf);
        evidence[k] = file;
      }
      // The whole screen at the end of the window, for context around the crops.
      if (shots && shots.after && n.rect) {
        evidence.screenshot = this.fileName('evidence', p, state.key, n.kind, 'screen');
        fs.writeFileSync(evidence.screenshot, shots.after);
      }
      delete full.rect;
      delete full.span;
      full.evidence = evidence;
      this.notes.push(full);
    }
  }

  /**
   * Take a screenshot now and each time the text on the screen changes (looked at every 100 ms, at most 8), until
   * stop(), which gives [{from, to, buf}]: when each was started and finished. Evidence for timing notes only.
   */
  watchShots(page) {
    const list = [];
    let on = true;
    const loop = (async () => {
      let last = null;
      while (on && list.length < 8) {
        const n = await this.driver.textChanges(page);
        if (n !== null && n !== last) {
          last = n;
          const from = Date.now();
          const buf = await this.driver.viewShot(page);
          if (buf) list.push({ from, to: Date.now(), buf });
        }
        if (on) await sleep(100);
      }
    })();
    return {
      stop: async () => {
        on = false;
        await loop;
        return list;
      },
    };
  }

  /** A screenshot of the screen cut down to `rect` with a box around it, or null when `rect` is not on it. */
  cropShot(buf, rect) {
    const png = readPng(buf);
    const scale = this.config.deviceScaleFactor;
    if (!inPicture(png, rect, scale)) return null;
    return cropWithBox(png, rect, { scale, pad: 48 });
  }

  /**
   * Look at the screen now: the in-page snapshot, the full-page screenshot, then what moved meanwhile (so it
   * can be left out) and the visible text. The checks run after all jobs (analyse()).
   */
  async inspectScreen(page, state, { screen, route, extraIssues = [], extraNotes = [], visualDiff = false, settled = true }) {
    const snap = await this.driver.snapshot(page);
    const buf = await this.driver.screenshot(page);
    const moved = await this.driver.remeasure(page);
    const parts = await this.driver.identityParts(page).catch(() => ({ texts: [] }));
    if (snap.unreachable.length) {
      const back = await this.driver.offAfterScroll(page);
      snap.unreachable = snap.unreachable.filter((u, i) => !back.includes(i));
    }
    const file = path.join(this.dirs().current, `${slug(screen)}__${state.key}.png`);
    return { snap, buf, moved, file, extraIssues, extraNotes, visualDiff, settled, screen, path: route ?? snap.path, state, texts: parts.texts };
  }

  /** Run the checks on a captured screen (no browser calls). */
  analyse(cap) {
    const png = readPng(cap.buf);
    // Contrast is only judged on a settled screen.
    const config = cap.settled ? this.config : { ...this.config, checks: { ...this.config.checks, contrast: false, background: false } };
    const { issues, notes } = runLayoutChecks(cap.snap, config, { png, scale: this.config.deviceScaleFactor, moved: cap.moved });
    const all = [...cap.extraIssues, ...issues];
    if (cap.visualDiff && this.on('visual-diff')) {
      const vd = this.visualDiff(png, cap.file);
      if (vd) all.push(vd);
    }
    if (cap.snap.untested) this.messages.push(`${cap.screen} [${cap.state.id}]: ${cap.snap.untested} items were not tested for the unreachable note (at most 250 are scrolled into view per screen)`);
    return { ...cap, png, issues: all, notes: [...cap.extraNotes, ...notes] };
  }

  commitScreen(r) {
    fs.writeFileSync(r.file, r.buf);
    const scale = this.config.deviceScaleFactor;
    this.addIssues(r.issues, { screen: r.screen, path: r.path, state: r.state, png: r.png, scale });
    this.addNotes(r.notes, { screen: r.screen, path: r.path, state: r.state, step: r.step ?? `open ${r.path}`, png: r.png, scale, screenshot: r.file, before: r.before ?? null });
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

  timing(entries, kind, end, where, { feedback = [], prior = null, start = null } = {}) {
    const f = this.config.flicker;
    return analyseFlicker(entries, { kind, ignore: this.ignoreRe, maxFlashMs: f.maxFlashMs, revertAfterMs: f.revertAfterMs, end, where, feedback, prior, start });
  }

  async visitRoute(page, state, route, withBurst) {
    const d = this.driver;
    for (const k of ['events', 'requests', 'dialogs']) d.take(page, k);
    const start = Date.now();
    let status = null;
    let loadError = null;
    try {
      status = await d.goto(page, this.url(route));
    } catch (e) {
      loadError = e.message.split('\n')[0];
    }
    const loaded = Date.now();
    const during = withBurst ? this.watchShots(page) : null;
    const st = await d.settle(page, { since: start });
    if (!st.settled) {
      this.messages.push(`${route} [${state.id}] had not settled after ${this.config.settle.timeout} ms${st.busy ? ` (${st.busy} was still showing)` : ''}; it was checked anyway, without contrast`);
    }
    if (withBurst) {
      const left = this.config.burst.duration - (Date.now() - loaded);
      if (left > 0) await sleep(left);
    }
    const extra = [];
    this.tellDialogs(d.take(page, 'dialogs'), `${route} [${state.id}]`);
    const events = d.take(page, 'events');
    if (loadError || (status && status >= 400)) events.unshift({ type: 'load', text: loadError ? `Page failed to load: ${loadError}` : `Page returned HTTP ${status}` });
    if (this.on('console-error')) extra.push(...consoleIssues(events));
    if (withBurst) {
      const shotsTaken = await during.stop();
      const tl = await d.timeline(page).catch(() => ({ log: [] }));
      const found = this.timing(tl.log, 'load', Date.now(), tl.where);
      if (found.length) {
        const after = await d.viewShot(page);
        this.pending.push({ notes: found, ctx: { screen: route, path: route, state, step: `open ${route} (while it loaded)`, shots: { during: shotsTaken, after } } });
      }
    }
    const cap = await this.inspectScreen(page, state, { screen: route, route, extraIssues: extra, extraNotes: requestNotes(d.take(page, 'requests').filter((r) => !r.page)), visualDiff: true, settled: st.settled });
    this.captured.push(cap);
    const parts = await d.identityParts(page);
    this.identitySet(state).add(seenIdentity(parts));
  }

  /** Under Messages: each browser dialog that opened, and that it was answered OK. */
  tellDialogs(list, where) {
    for (const x of list) this.messages.push(`${where}: the app opened ${describeDialog(x)}`);
  }

  identitySet(state) {
    if (!this.checked) this.checked = new Map();
    if (!this.checked.has(state.id)) this.checked.set(state.id, new Set());
    return this.checked.get(state.id);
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
    const f = this.config.flowStates;
    if (f === 'all') return this.states;
    if (f === 'none') return [];
    if (Array.isArray(f)) return this.states.filter((s) => f.includes(s.id));
    return this.states.slice(0, 1);
  }

  async stepState(page, opts = {}) {
    return this.driver.stepState(page, opts);
  }

  async runFlow(flow, state) {
    const d = this.driver;
    const c = this.config;
    const context = await d.newContext(state);
    const page = await d.newPage(context);
    const label = (i) => `flow "${flow.name}" step ${i + 1}`;
    const stepName = (i) => `${label(i)} (${describeStep(flow.steps[i])})`;
    const screenKey = `flow:${flow.name}`;
    const history = []; // {i, identity, path}
    const watched = []; // expects watched in the background: {i, step, path, until, shot}
    const looked = new Set();
    let open = null; // the window of the last action: {i, mark, docId, path, load, before, during, feedback, prior}
    let prevShot = null; // the screen after the previous step
    let dialogs = []; // browser dialogs opened since the last action: {i, type, text, value}
    const fallback = (p) => ({ path: p, texts: [], onScreen: [], layout: [], docId: null, now: Date.now(), changes: null, log: [] });

    // Timing notes for the window of an action, from the action to now (the next action, or the end of the flow).
    const closeWindow = async (afterShot) => {
      if (!open) return;
      const w = open;
      open = null;
      const tl = await d.timeline(page).catch(() => ({ log: [] }));
      const sameDoc = tl.docId === w.docId;
      const entries = windowEntries(tl.log, sameDoc ? w.mark : 0);
      const kind = w.load || !sameDoc ? 'load' : 'action';
      const found = this.timing(entries, kind, Date.now(), tl.where, { feedback: w.feedback, prior: kind === 'action' ? w.prior : null, start: sameDoc ? w.mark : null });
      if (found.length) this.pending.push({ notes: found, ctx: { screen: screenKey, path: w.path, state, step: stepName(w.i), shots: { before: w.before, during: w.during, after: afterShot } } });
      // Expects of this window that stopped holding, unless a timing note above already shows the same text.
      for (const lost of w.lost) {
        const text = lost.item.step.target.text ? lost.item.step.target.text.toLowerCase() : null;
        if (text && found.some((n) => String(n.text || '').toLowerCase().includes(text))) continue;
        this.pending.push(lost.note);
      }
    };

    try {
      for (let i = 0; i < flow.steps.length; i++) {
        const step = flow.steps[i];
        this.log(`  ${state.id}  ${label(i)}: ${describeStep(step)}`);
        const acting = step.kind === 'tap' || step.kind === 'type' || step.kind === 'goto' || step.kind === 'reload';
        const before = await this.stepState(page, { identity: true, timeline: acting }).catch(() => fallback(''));
        // Before an action changes the screen: expects still in their watch window are checked once more, and the
        // last action's window is closed.
        if (acting) {
          await this.checkWatched(page, watched, { flow, state, screenKey, label, i, before: true, window: open, shot: prevShot });
          await closeWindow(prevShot);
          watched.length = 0;
        }
        const mark = before.now;
        const beforeId = screenIdentity(before.path, before.texts);
        d.take(page, 'events');
        if (acting) dialogs = [];
        let failure = null;
        let during = null;
        let shots = null;
        let settled = true;
        try {
          switch (step.kind) {
            case 'goto':
              await d.goto(page, this.url(step.route));
              break;
            case 'reload':
              await page.reload({ waitUntil: 'load', timeout: c.settle.loadTimeout });
              break;
            case 'tap':
              await this.tapStep(page, step);
              break;
            case 'type':
              await this.typeStep(page, step);
              break;
            case 'wait':
              await sleep(step.ms);
              break;
            case 'expect':
              failure = await this.expectStep(page, step, open ? open.mark : mark, watched, i, dialogs);
              break;
          }
          if (acting) {
            const actedAt = Date.now();
            shots = this.watchShots(page);
            settled = (await d.settle(page, step.kind === 'goto' || step.kind === 'reload' ? { since: mark } : {})).settled;
            const left = c.burst.duration - (Date.now() - actedAt);
            if (left > 0) await sleep(left);
            during = await shots.stop();
            if (step.kind === 'tap' && step.navigates) failure = await this.navigated(page, before, beforeId, actedAt);
          }
        } catch (e) {
          failure = e instanceof FlowError ? e : new FlowError(e.message.split('\n')[0], true);
        } finally {
          await shots?.stop();
        }

        const after = await this.stepState(page, { identity: true }).catch(() => fallback(before.path));
        const afterId = screenIdentity(after.path, after.texts);
        const afterShot = await d.viewShot(page);
        for (const w of watched) w.shot ??= afterShot;
        const events = d.take(page, 'events');
        const opened = d.take(page, 'dialogs').map((x) => ({ i, ...x }));
        this.tellDialogs(opened, `${stepName(i)} [${state.id}]`);
        dialogs.push(...opened);
        const failed = requestNotes(d.take(page, 'requests'));
        if (failed.length) this.pending.push({ notes: failed, ctx: { screen: screenKey, path: after.path, state, step: stepName(i), shots: { before: prevShot, after: afterShot } } });
        if (acting) {
          open = {
            i,
            mark,
            docId: after.docId,
            path: after.path,
            load: step.kind === 'goto' || step.kind === 'reload' || after.docId !== before.docId,
            before: prevShot,
            during,
            feedback: step.kind === 'tap' && page.__ss.lastTappedText ? [page.__ss.lastTappedText] : [],
            prior: priorTexts(before.log || [], mark),
            lost: [],
          };
        }
        const stepIssues = [];
        if (this.on('console-error')) stepIssues.push(...consoleIssues(events));

        // Expects watched in the background must still hold while the flow stays on the same path.
        if (!acting) await this.checkWatched(page, watched, { flow, state, screenKey, label, i, before: false, window: open, shot: afterShot });

        // A tap after which nothing in the page changed at all (no text, element or attribute) and that went nowhere.
        // Not when it opened a browser dialog, or when an error it threw or logged is already an issue.
        if (step.kind === 'tap' && !opened.length && !events.length && (!failure || failure.navigates) && !page.__ss.lastTappedNative && before.changes !== null && after.changes === before.changes && after.docId === before.docId && after.path === before.path) {
          this.pending.push({
            notes: [{ kind: 'no-change', observed: `After tapping ${describeTarget(step.target)} nothing in the page changed: no text, element, attribute or inline style, and it did not navigate.`, text: step.target.text ?? null, ...(page.__ss.lastTappedAt ?? {}), key: `no-change|${flow.name}|${i}` }],
            ctx: { screen: screenKey, path: after.path, state, step: stepName(i), shots: { before: prevShot, after: afterShot } },
          });
        }
        // Back on a screen this flow already showed, after going somewhere else in between.
        // Only a round trip counts: some screen in between was on another path (an Undo that puts the screen back
        // as it was is not a loop).
        const earlier = history.find((h) => h.identity === afterId);
        if (earlier && (step.kind === 'tap' || failure) && history.some((h) => h.i > earlier.i && h.path !== after.path) && history[history.length - 1].identity !== afterId) {
          this.pending.push({
            notes: [{ kind: 'loop', observed: `After ${stepName(step.kind === 'tap' ? i : Math.max(0, i - 1))} the app showed the same screen as after ${stepName(earlier.i)} (${after.path}, the same text on it)${failure ? `, and then ${label(i)} failed` : ''}.`, text: null, key: `loop|${flow.name}|${earlier.i}` }],
            ctx: { screen: screenKey, path: after.path, state, step: stepName(i), shots: { before: prevShot, after: afterShot } },
          });
        }

        if (failure && this.on('flow')) {
          stepIssues.push({
            check: 'flow',
            severity: 'high',
            message: `${stepName(i)} failed: ${failure.message.replace(/[.\s]+$/, '')}.${dialogs.length ? ` Since the last action the app opened ${dialogs.map(describeDialog).join(', and ')}.` : ''}${failure.abort && i < flow.steps.length - 1 ? ' The rest of the flow was skipped.' : ''}`,
            selector: null,
            text: step.target?.text ?? null,
            rect: null,
            key: `step|${flow.name}|${i}`,
            fix:
              failure.fix ??
              (step.kind === 'expect'
                ? `Make the screen at ${after.path} ${step.visible ? 'show' : 'hide'} ${describeTarget(step.target)} at this point in the flow, or update the flow if the expectation is out of date.`
                : step.kind === 'tap' || step.kind === 'type'
                ? `Make ${describeTarget(step.target)} reachable and tappable on ${after.path}, or update the flow if the UI changed on purpose.`
                : `Check that ${after.path} loads.`),
          });
        }
        this.addIssues(stepIssues, { screen: screenKey, path: after.path, state, png: null, scale: 1 });

        history.push({ i, identity: afterId, path: after.path });
        if (failure && failure.abort) break;
        // Every new screen the flow reaches is looked at (checked after all jobs, in a fixed order).
        const seen = seenIdentity(after);
        if (!looked.has(seen)) {
          looked.add(seen);
          if (!acting) settled = (await d.settle(page)).settled;
          const cap = await this.inspectScreen(page, state, { screen: `${screenKey} step ${i + 1}`, route: after.path, settled }).catch(() => null);
          if (!settled) this.messages.push(`${stepName(i)} [${state.id}] had not settled after ${c.settle.timeout} ms; the screen was checked anyway, without contrast`);
          if (cap) this.flowScreens.push({ order: [this.config.flows.indexOf(flow), this.states.indexOf(state), i], identity: seen, cap: { ...cap, step: stepName(i), before: prevShot } });
        }
        prevShot = afterShot;
      }
      // The flow ended: the last action's window closes now; expects still being watched are checked once more
      // when their window ends.
      const left = Math.max(0, ...watched.map((w) => w.until - Date.now()));
      if (watched.length && left > 0) await sleep(left);
      const endShot = await d.viewShot(page);
      await this.checkWatched(page, watched, { flow, state, screenKey, label, i: flow.steps.length - 1, before: false, window: open, shot: endShot, final: true });
      await closeWindow(endShot);
    } finally {
      await context.close().catch(() => {});
    }
  }

  /**
   * Expects that passed are watched in the background until burst.duration after they passed (unless they set
   * `watch`, which is checked in the step itself). One that no longer holds becomes a `revert` note when the
   * action's window closes, unless a timing note of the same window already shows the same text.
   */
  async checkWatched(page, watched, { flow, state, screenKey, label, i, before, window: w, shot = null, final = false }) {
    if (!w) return;
    const now = Date.now();
    for (let k = watched.length - 1; k >= 0; k--) {
      const item = watched[k];
      if (!final && item.until < now) continue;
      const vis = await this.driver.visibility(page, item.step.target).catch(() => null);
      if (!vis || vis.visible === item.step.visible || vis.unsure || vis.onlyTapped) continue;
      watched.splice(k, 1);
      const path = (await this.driver.identityParts(page).catch(() => ({ path: item.path }))).path;
      if (path !== item.path) continue;
      const what = describeTarget(item.step.target);
      const when = before ? `just before ${label(i)} (${describeStep(flow.steps[i])})` : final ? 'when the flow ended' : `after ${label(i)} (${describeStep(flow.steps[i])})`;
      w.lost.push({
        item,
        note: {
          notes: [{ kind: 'revert', observed: `${what} was ${item.step.visible ? 'showing' : 'hidden'} at ${label(item.i)}, as expected, but ${item.step.visible ? 'was gone' : 'was showing again'} ${when}, ${Math.round((now - item.shownAt) / 100) / 10} s later.`, text: item.step.target.text ?? item.step.target.testID ?? null, ...(item.at ?? vis.at ?? {}), key: `watch|${flow.name}|${item.i}` }],
          ctx: { screen: screenKey, path, state, step: `${label(item.i)} (${describeStep(item.step)})`, shots: { before: item.shot, after: shot ?? (await this.driver.viewShot(page)) } },
        },
      });
    }
  }

  /**
   * tap: one timeout for the whole step. Look for the target (every 100 ms), then tap it with what is left of
   * stepTimeout. A target replaced in the page before the tap was sent (a re-render) is looked for again.
   */
  async tapStep(page, step) {
    const timeout = this.config.stepTimeout;
    const what = describeTarget(step.target);
    const end = Date.now() + timeout;
    let lost = null;
    for (;;) {
      const r = await this.driver.waitForTarget(page, step.target, Math.max(0, end - Date.now()));
      if (!r.handle) throw lost ? tapFailure(lost, what, timeout) : new FlowError(`could not find ${what} to tap within ${timeout} ms${whyNot(r)}`, true, r.present ? `${what} is in the page but was not visible when the tap looked for it. If it is in a toast that had already gone, compare how long the toast stays with the time the flow takes to reach it (a busy machine is slower); otherwise find what should bring it into view.` : null);
      try {
        await this.driver.tap(page, r.handle, end - Date.now());
        return;
      } catch (e) {
        if (!/not attached to the DOM/i.test(e.message) || Date.now() >= end) throw tapFailure(e, what, timeout);
        lost = e;
      } finally {
        r.handle.dispose().catch(() => {});
      }
    }
  }

  /** type: one timeout for finding the field and filling it. */
  async typeStep(page, step) {
    const timeout = this.config.stepTimeout;
    const what = describeTarget(step.target);
    const end = Date.now() + timeout;
    const r = await this.driver.waitForTarget(page, step.target, timeout);
    if (!r.handle) throw new FlowError(`could not find the field ${what} within ${timeout} ms${whyNot(r)}`, true);
    try {
      await r.handle.fill(step.text, { timeout: Math.max(1, end - Date.now()) });
    } catch (e) {
      throw new FlowError(`could not type into ${what} within ${timeout} ms: ${String(e.message).split('\n')[0].replace(/^[a-zA-Z.]+: /, '')}`, true);
    } finally {
      r.handle.dispose().catch(() => {});
    }
  }

  /**
   * expect: polls every 100 ms for expectTimeout ms until the target's visibility is as expected (README "What
   * visible means"). `transient` also passes if the text was on the screen at any moment since the last action
   * (from the timeline), or in a browser dialog. An expect never fails on what cannot be told (`unsure`: at best
   * under a picture or a half-transparent layer). `watch` holds the flow that long and checks again. Returns a FlowError or null.
   */
  async expectStep(page, step, since, watched, i, dialogs = []) {
    const c = this.config;
    const d = this.driver;
    const end = Date.now() + c.expectTimeout;
    let vis;
    for (;;) {
      vis = await d.visibility(page, step.target);
      if (vis.visible === step.visible && !vis.unsure) break;
      if (Date.now() >= end) break;
      await sleep(100);
    }
    let ok = vis.visible === step.visible || vis.unsure;
    if (!ok && step.transient && step.visible && step.target.text) {
      ok = dialogs.some((x) => textMatches(step.target, x.text));
    }
    if (!ok && step.transient && step.visible && step.target.text) {
      const tl = await d.timeline(page).catch(() => ({ log: [] }));
      ok = windowEntries(tl.log, since).some((e) => e.t >= since && [...onScreenTexts(e), ...(e.live || [])].some((t) => textMatches(step.target, t)));
    }
    const what = describeTarget(step.target);
    if (!ok) {
      if (vis.onlyTapped) {
        return new FlowError(`${what} only shows on the control tapped just before, which already showed it before the tap, so it does not count (waited ${c.expectTimeout} ms)`, false, `Expect something the tap changes elsewhere on the screen, or check the control itself with a role or testID target.`);
      }
      const offScreen = step.visible && vis.present > 0;
      return new FlowError(
        `expected ${what} to be ${step.visible ? 'visible' : 'hidden'}, but it ${step.visible ? 'never became visible' : 'is visible'} (waited ${c.expectTimeout} ms)${offScreen ? `; it is in the page (${vis.present} match${vis.present === 1 ? '' : 'es'}) but a person cannot see it: not on top on the screen, and scrolling did not bring it into view${vis.why ? `; ${vis.why}` : ''}` : ''}`,
        false,
        offScreen ? `${what} is rendered but not visible: check its position, size, the transform or class that should bring it into view, and anything drawn over it.` : null,
      );
    }
    if (step.transient) return null;
    const shownAt = Date.now();
    const path = (await d.identityParts(page).catch(() => ({ path: '' }))).path;
    if (step.watch != null) {
      await sleep(step.watch);
      const again = await d.visibility(page, step.target);
      if (again.visible !== step.visible && !again.unsure && !again.onlyTapped) {
        return new FlowError(`${what} was ${step.visible ? 'visible' : 'hidden'} at first, but ${step.visible ? 'no longer visible' : 'visible'} ${step.watch} ms later (watch)`, false);
      }
      return null;
    }
    watched.push({ i, step, path, shownAt, at: vis.at, until: shownAt + c.burst.duration, shot: null }); // shot: the screenshot taken after this step
    return null;
  }

  /** navigates: true. The path, the document or the screen's text must change within stepTimeout of the tap. */
  async navigated(page, before, beforeId, actedAt) {
    const c = this.config;
    for (;;) {
      const now = await this.stepState(page, { identity: true }).catch(() => null);
      if (now && (now.path !== before.path || now.docId !== before.docId || screenIdentity(now.path, now.texts) !== beforeId)) return null;
      if (Date.now() - actedAt >= c.stepTimeout) break;
      await sleep(100);
    }
    const e = new FlowError(`the step says it navigates, but the screen did not change within ${c.stepTimeout} ms of the tap (same path, same text)`, true);
    e.navigates = true;
    return e;
  }

  async run() {
    this.prepare();
    const started = Date.now();
    const flowStates = this.flowStates();
    const stateJobs = this.states.map((s, i) => () => this.sweepState(s, i));
    const flowJobs = flowStates.flatMap((state) => this.config.flows.map((f) => () => this.runFlow(f, state)));
    await Promise.all([pool(stateJobs, this.config.concurrency, (job) => job()), pool(flowJobs, this.config.concurrency, (job) => job())]);
    // Route screens in a fixed order (state, then route); then flow screens not already checked as a route.
    const at = (cap) => [this.states.indexOf(cap.state), this.routes.indexOf(cap.path)];
    for (const cap of this.captured.sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1])) this.commitScreen(this.analyse(cap));
    const cmp = (a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2];
    for (const f of this.flowScreens.sort(cmp)) {
      const seen = this.identitySet(f.cap.state);
      if (seen.has(f.identity)) continue;
      seen.add(f.identity);
      this.commitScreen(this.analyse(f.cap));
    }
    this.captured = [];
    this.flowScreens = [];
    // Timing notes, in a fixed order too.
    const order = (p) => [p.ctx.screen.startsWith('flow:') ? 1 : 0, this.states.indexOf(p.ctx.state), p.ctx.screen];
    this.pending.sort((a, b) => {
      const x = order(a);
      const y = order(b);
      return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
    });
    for (const p of this.pending) this.addNotes(p.notes, p.ctx);
    this.pending = [];
    if (this.on('content')) {
      const ordered = [...this.screens].sort((a, b) => a.screen.localeCompare(b.screen) || a.state.localeCompare(b.state));
      for (const n of contentByScheme(ordered)) {
        const { screen, path: p, state: stateId, ...rest } = n;
        this.addNotes([rest], { screen, path: p, state: this.states.find((x) => x.id === stateId), step: `open ${p}` });
      }
    }
    return {
      screens: this.screens,
      issues: this.issues,
      notes: this.notes,
      messages: this.messages,
      durationMs: Date.now() - started,
      flowStates: flowStates.map((s) => s.id),
    };
  }
}

function whyNot(r) {
  if (r.hidden && r.hidden === r.present) return ': the only matches are inside inert, hidden or aria-hidden content (such as an inactive tab screen), which a person cannot tap';
  if (r.present) return `: it is in the page (${r.present} match${r.present === 1 ? '' : 'es'}) but a person cannot see it (not on top on the screen, and scrolling did not bring it into view${r.why ? `; ${r.why}` : ''})`;
  return '';
}

/** request note: failed requests, one per method, URL and answer. */
export function requestNotes(list) {
  const seen = new Map();
  for (const r of list) {
    const key = `request|${r.method} ${r.url.replace(/^https?:\/\/[^/]+/, '')}|${r.answer}`;
    if (seen.has(key)) seen.get(key).times++;
    else seen.set(key, { ...r, key, times: 1 });
  }
  return [...seen.values()].map((r) => ({
    kind: 'request',
    observed: `${r.method} ${r.url} ${/^HTTP/.test(r.answer) ? `was answered with ${r.answer}` : `failed (${r.answer})`}${r.times > 1 ? `, ${r.times} times` : ''}.`,
    text: null,
    key: r.key,
  }));
}

/** 'a confirm dialog, "Delete this list?"; screensweep answered OK'. */
export function describeDialog({ type, text, value }) {
  const what = type === 'beforeunload' ? 'a "leave this page?" dialog' : `${type === 'alert' ? 'an' : 'a'} ${type} dialog, "${truncate(String(text).replace(/\s+/g, ' ').trim(), 120)}"`;
  return `${what}; screensweep answered OK${type === 'prompt' ? ` with ${value ? `its default text, "${truncate(value, 60)}"` : 'no text'}` : ''}`;
}

/**
 * Identity used to decide whether a screen a flow reached was already checked: path, the text on the screen,
 * and where the on-screen text blocks are, rounded to 16 px (a layout that moved with the same text is new).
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

export { truncate };
