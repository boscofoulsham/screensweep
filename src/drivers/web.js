// Web driver: Playwright (playwright-core, no bundled browser download) driving Chrome.
// Playwright API: https://playwright.dev/docs/api/class-browsertype#browser-type-launch
// Large text uses the DevTools protocol method Page.setFontSizes to raise the default font size:
//   https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-setFontSizes
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { timelineInit, textScaleInit, domQuietFor, busyState, collectSnapshot, remeasure, offAfterScroll, toTop, closeLook, readTimeline, readIdentity, fontsReady, tapCandidates, matchState, rememberTap, readStep, readChanges } from '../inpage.js';
import { UsageError, sleep } from '../util.js';

const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

/** Work out which Chrome to launch. Order: config/flag, SCREENSWEEP_CHROME, well-known paths. */
export function findChrome({ chromePath = null, env = process.env, exists = fs.existsSync } = {}) {
  if (chromePath) {
    if (!exists(chromePath)) throw new UsageError(`Chrome not found at ${chromePath} (from --chrome or "chromePath").`);
    return chromePath;
  }
  if (env.SCREENSWEEP_CHROME) {
    if (!exists(env.SCREENSWEEP_CHROME)) throw new UsageError(`SCREENSWEEP_CHROME points to ${env.SCREENSWEEP_CHROME}, which does not exist.`);
    return env.SCREENSWEEP_CHROME;
  }
  return CHROME_CANDIDATES.find((p) => exists(p)) ?? null;
}

const NO_BROWSER = `Could not find Chrome or Chromium.
Install Google Chrome, or point screensweep at a Chrome/Chromium binary:
  screensweep run --chrome /path/to/chrome
  SCREENSWEEP_CHROME=/path/to/chrome screensweep run
or install Playwright's own Chromium: npx playwright install chromium`;

export async function launchBrowser({ chromePath = null, launcher = chromium } = {}) {
  const exe = findChrome({ chromePath });
  const opts = { headless: true, args: ['--hide-scrollbars', '--disable-gpu', '--font-render-hinting=none'] };
  if (exe) return launcher.launch({ ...opts, executablePath: exe });
  try {
    return await launcher.launch({ ...opts, channel: 'chrome' });
  } catch {
    try {
      return await launcher.launch(opts); // Playwright's bundled Chromium, if installed
    } catch {
      throw new UsageError(NO_BROWSER);
    }
  }
}

const TRACKED = new Set(['document', 'script', 'stylesheet', 'fetch', 'xhr', 'image', 'font']);

// Quotes are written as \x27 / \x22: Playwright serialises a getByText(RegExp) into a selector string, and a raw
// quote in the source breaks it once .filter() is chained ("Invalid flags supplied to RegExp constructor").
const escapeRe = (t) =>
  t
    .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    .replace(/'/g, '\\x27')
    .replace(/"/g, '\\x22')
    .replace(/`/g, '\\x60');
/** Case-sensitive whole-word match: "Vegetarian" matches "Diet: Vegetarian" but not "Set vegetarian" or "Vegetarians". */
export function wordRegExp(text) {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(String(text).replace(/\s+/g, ' ').trim())}(?![\\p{L}\\p{N}_])`, 'u');
}

/** The same rule as isVisible(), for plain strings (used on the recorded text timeline). */
export function textMatches(target, s) {
  const mode = target.match || 'word';
  const t = String(target.text).replace(/\s+/g, ' ').trim();
  const v = String(s).replace(/\s+/g, ' ').trim();
  if (mode === 'exact') return v === t;
  if (mode === 'substring') return v.toLowerCase().includes(t.toLowerCase());
  return wordRegExp(t).test(v);
}

// Errors that only mean "the page changed under us" (navigation, a re-render that dropped a handle).
const STALE = /disposed|not attached|Execution context was destroyed|Target page, context or browser has been closed|Cannot find context|navigat/i;
const RANK = { now: 0, scroll: 1, maybe: 2 };
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];

export class WebDriver {
  constructor(browser, config) {
    this.browser = browser;
    this.config = config;
  }

  static async launch(config) {
    return new WebDriver(await launchBrowser({ chromePath: config.chromePath }), config);
  }

  async newContext(state) {
    const c = this.config;
    const context = await this.browser.newContext({
      viewport: state.viewport,
      deviceScaleFactor: c.deviceScaleFactor,
      isMobile: true,
      hasTouch: true,
      colorScheme: state.scheme,
      reducedMotion: 'no-preference',
      locale: 'en-GB',
      timezoneId: 'UTC',
      ...(c.httpCredentials ? { httpCredentials: c.httpCredentials } : {}),
    });
    await context.addInitScript(timelineInit, { interval: c.burst.interval });
    if (state.largeText) await context.addInitScript(textScaleInit, c.largeTextScale);
    context.__ssState = state;
    return context;
  }

  /** Open a page with console/network tracking. `page.__ss.events` collects errors for the current screen. */
  async newPage(context) {
    const page = await context.newPage();
    const state = context.__ssState;
    if (state.largeText) {
      const cdp = await context.newCDPSession(page);
      const scale = this.config.largeTextScale;
      await cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * scale), fixed: Math.round(13 * scale) } });
    }
    const track = { events: [], requests: [], dialogs: [], inflight: new Set(), lastNet: Date.now(), navs: [] };
    page.__ss = track;
    // Every main-frame navigation (including history.pushState and redirects), for redirect-loop detection.
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) track.navs.push({ t: Date.now(), url: f.url() });
    });
    page.on('domcontentloaded', () => {
      track.lastTappedBefore = []; // a new document: the tapped control is gone
    });
    page.on('console', (msg) => {
      // Lines the browser writes itself ("Failed to load resource: ...", a blocked request) have text but no
      // arguments: they are not the app calling console.error. Failed requests are kept below, for a note.
      if (msg.type() === 'error' && (msg.args().length || !msg.text())) {
        const loc = msg.location();
        track.events.push({ type: 'console', text: msg.text(), location: loc && loc.url ? (loc.lineNumber ? `${loc.url}:${loc.lineNumber}` : loc.url) : null });
      }
    });
    page.on('pageerror', (err) => {
      // Top stack frame, so the fix can point at a file and line.
      const frame = /\(?((?:https?|file):\/\/[^\s)]+:\d+:\d+)\)?/.exec(String(err.stack || '').split('\n').slice(1).join('\n'));
      track.events.push({ type: 'pageerror', text: `${err.name}: ${err.message}`, location: frame ? frame[1] : null });
    });
    page.on('request', (r) => {
      if (!TRACKED.has(r.resourceType())) return;
      track.inflight.add(r);
      track.lastNet = Date.now();
    });
    const done = (r) => {
      if (track.inflight.delete(r)) track.lastNet = Date.now();
    };
    page.on('requestfinished', done);
    page.on('requestfailed', (r) => {
      done(r);
      // Cancelled by the app or by leaving the page: not a failure.
      const why = r.failure()?.errorText || 'no answer';
      if (!/ERR_ABORTED/.test(why)) failed(r, why);
    });
    page.on('response', (r) => {
      if (r.status() >= 400) failed(r.request(), `HTTP ${r.status()}`);
    });
    // Chrome fetches /favicon.ico by itself, once per context and at a time of its choosing. The query string is left
    // out: it can hold a token.
    const failed = (r, answer) => {
      const url = r.url().replace(/[?#].*$/, '');
      if (!/\/favicon\.ico$/.test(url)) track.requests.push({ method: r.method(), url, answer, page: r.isNavigationRequest() && r.frame() === page.mainFrame() });
    };
    // Every browser dialog is answered OK at once; without this Playwright would answer Cancel.
    page.on('dialog', (d) => {
      const value = d.type() === 'prompt' ? d.defaultValue() : null;
      track.dialogs.push({ type: d.type(), text: d.message(), value });
      d.accept(value ?? undefined).catch(() => {});
    });
    return page;
  }

  /** Take (and clear) what was gathered since the last call: console `events`, failed `requests`, or `dialogs`. */
  take(page, what) {
    const list = page.__ss[what];
    page.__ss[what] = [];
    return list;
  }

  /**
   * Wait for fonts, the network and the DOM to go quiet, and for loading markers (aria-busy, skeletons)
   * to go away; an indeterminate spinner is waited for at most settle.spinnerTimeout.
   * Returns {settled, busy}: busy names the loading marker still showing when the cap was reached.
   */
  async settle(page, { since = null } = {}) {
    const { quiet, timeout, spinnerTimeout, minWait = 0 } = this.config.settle;
    const start = Date.now();
    const from = since ?? start;
    await page.evaluate(fontsReady).catch(() => {});
    let busy = null;
    while (Date.now() - start < timeout) {
      const domQuiet = await page.evaluate(domQuietFor, quiet).catch(() => true);
      const t = page.__ss;
      const netQuiet = t.inflight.size === 0 && Date.now() - t.lastNet >= quiet;
      const b = await page.evaluate(busyState).catch(() => ({ busy: null, spinner: null, animating: false }));
      busy = b.busy || (b.animating ? 'a running CSS animation or transition' : null);
      const spinnerOk = !b.spinner || Date.now() - start >= spinnerTimeout;
      // Every state gets the same minimum time after navigation, so a CSS-only placeholder that
      // causes no DOM churn is not captured in one state and missed in another.
      const longEnough = Date.now() - from >= minWait;
      if (domQuiet && netQuiet && !b.busy && !b.animating && spinnerOk && longEnough) return { settled: true, busy: null };
      await sleep(40);
    }
    return { settled: false, busy };
  }

  /**
   * Navigate and wait for the load event. A cold dev server (Metro bundling on first request)
   * can take a while, so a timeout is retried once before it is reported.
   */
  async goto(page, url) {
    const timeout = this.config.settle.loadTimeout;
    let res;
    try {
      res = await page.goto(url, { waitUntil: 'load', timeout });
    } catch (e) {
      if (!/Timeout/i.test(e.message)) throw e;
      res = await page.goto(url, { waitUntil: 'load', timeout });
    }
    return res ? res.status() : null;
  }

  /** One round trip for a flow step's bookkeeping (see readStep in inpage.js). */
  async stepState(page, opts = {}) {
    return page.evaluate(readStep, opts);
  }

  async timeline(page) {
    return page.evaluate(readTimeline);
  }

  /** How many times the text on the screen has changed in this document (null while it cannot be read). */
  async textChanges(page) {
    return page.evaluate(readChanges).catch(() => null);
  }

  async identityParts(page) {
    return page.evaluate(readIdentity);
  }

  async snapshot(page) {
    await page.evaluate(toTop);
    try {
      return await page.evaluate(collectSnapshot);
    } catch (e) {
      await page.evaluate(closeLook).catch(() => {}); // never leave the page changed
      throw e;
    }
  }

  /** Which items of the snapshot's `unreachable` list one scroll moves (see offAfterScroll in inpage.js). */
  async offAfterScroll(page) {
    return page.evaluate(offAfterScroll).catch(() => []);
  }

  /** What moved since the last snapshot (see remeasure in inpage.js). */
  async remeasure(page) {
    return page.evaluate(remeasure).catch(() => null);
  }

  /** The whole page, for the screen's checks, crops and the visual baseline. */
  async screenshot(page) {
    return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  }

  /** The screen as it is now, for evidence in notes. Animations are left running: this must not change the page. */
  async viewShot(page) {
    return page.screenshot({ fullPage: false, caret: 'hide' }).catch(() => null);
  }

  /**
   * The Playwright locators a target can match, in order of preference: testID, role (+ name), label,
   * placeholder, selector, a field name (label, placeholder or testID), then text: exact names and text first, then the
   * target's `match` (default: whole words, case-sensitive; "substring": anywhere, any case; "exact": only the
   * first set).
   */
  candidates(page, target) {
    const sets = [];
    if (target.testID) sets.push(page.getByTestId(target.testID));
    // The whole name first, then names that contain it as whole words: "Play" is never "Open player".
    const names = (v) => (target.exact ? [v] : [v, wordRegExp(v)]);
    if (target.role && !target.name) sets.push(page.getByRole(target.role));
    if (target.role && target.name) for (const name of names(target.name)) sets.push(page.getByRole(target.role, { name, exact: true }));
    if (target.label) for (const v of names(target.label)) sets.push(page.getByLabel(v, { exact: true }));
    if (target.placeholder) for (const v of names(target.placeholder)) sets.push(page.getByPlaceholder(v, { exact: true }));
    if (target.selector) sets.push(page.locator(target.selector));
    if (target.field) for (const v of names(target.field)) sets.push(page.getByLabel(v, { exact: true }), page.getByPlaceholder(v, { exact: true }));
    if (target.field) sets.push(page.getByTestId(target.field));
    if (target.text) {
      const mode = target.match || 'word';
      sets.push(page.getByText(target.text, { exact: true }));
      if (mode === 'word') sets.push(page.getByText(wordRegExp(target.text)));
      if (mode === 'substring') sets.push(page.getByText(target.text));
    }
    return sets;
  }

  /**
   * Pick the element a tap (or type) goes to, now. The first set of candidates (see candidates()) with a match a
   * person can see wins; within it, a match on the screen now beats one reachable by scrolling, one that takes taps
   * beats one with pointer-events: none, a control beats plain text, then document order. Matches inside inert,
   * hidden or aria-hidden content never count. Whether the tap would land is Playwright's test, in tap().
   * Returns {handle} or {handle: null, hidden, present, why}.
   */
  async pick(page, target) {
    let hidden = 0;
    let present = 0;
    let why = null;
    for (const set of this.candidates(page, target)) {
      let handles;
      try {
        handles = await set.elementHandles();
      } catch (e) {
        if (!STALE.test(e.message)) throw e;
        continue;
      }
      if (!handles.length) continue;
      let ranked;
      try {
        ranked = await page.evaluate(tapCandidates, handles);
      } catch (e) {
        if (!STALE.test(e.message)) throw e;
        continue;
      }
      // The sets overlap (an exact match is also a word match), so the largest one counts.
      if (ranked.length > present) {
        present = ranked.length;
        hidden = ranked.filter((r) => r.state === 'closed').length;
      }
      let best = null;
      for (const r of ranked) {
        why = why || r.why;
        if (!(r.state in RANK)) continue;
        const score = [RANK[r.state], r.takes ? 0 : 1, r.interactive ? 0 : 1, r.index];
        if (!best || compare(score, best.score) < 0) best = { score, r };
      }
      if (best) {
        for (const h of handles) if (h !== handles[best.r.index]) h.dispose().catch(() => {});
        return { handle: handles[best.r.index] };
      }
      for (const h of handles) h.dispose().catch(() => {});
    }
    return { handle: null, hidden, present, why };
  }

  /** Wait up to `timeout` ms for pick() to find something (polling every 100 ms). */
  async waitForTarget(page, target, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const r = await this.pick(page, target);
      if (r.handle || Date.now() >= end) return r;
      await sleep(100);
    }
  }

  /**
   * Tap an element found by pick(), with Playwright's own checks (visible, stable, enabled, receives the tap),
   * within `timeout` ms. Remembers the control and its text first (see matchState in inpage.js).
   */
  async tap(page, handle, timeout) {
    const r = await page.evaluate(rememberTap, handle).catch(() => ({ texts: [], native: false }));
    page.__ss.lastTappedBefore = r.texts;
    page.__ss.lastTappedText = r.texts[0] || '';
    page.__ss.lastTappedNative = r.native;
    page.__ss.lastTappedAt = r.at ?? null;
    await handle.tap({ timeout: Math.max(1, timeout) });
  }

  /**
   * For `expect`: {visible, onlyTapped, present}. Visible: some match of the target can be seen by a person now
   * (window.__ss.lib.seeable is 'now' or 'scroll'; README "What visible means"). Text inside the control the
   * flow last tapped does not count when that control already showed the text before the tap; `onlyTapped` says
   * that was the only place it was. `unsure`: at best it is under a picture or a half-transparent layer, so it
   * cannot be told whether it can be seen; no expect fails on that. `present`: matches in the page at all, seen or not.
   * `at`: selector and box of the first one seen.
   */
  async visibility(page, target) {
    let sets = this.candidates(page, target);
    // Text targets: the target's own match mode only (an exact match is also a word match).
    if (target.text && !target.testID && !target.role && !target.label && !target.placeholder && !target.selector) sets = sets.slice(-1);
    const before = page.__ss.lastTappedBefore || [];
    const tapped = Boolean(target.text) && before.some((t) => textMatches(target, t));
    let shown = 0;
    let inside = 0;
    let maybe = 0;
    let present = 0;
    let why = null;
    let at = null;
    for (const set of sets) {
      try {
        const r = await set.evaluateAll(matchState, tapped);
        shown += r.shown;
        inside += r.inside;
        maybe += r.maybe;
        present += r.present;
        why = why || r.why;
        at = at || r.at;
      } catch (e) {
        if (!STALE.test(e.message)) throw e;
      }
      if (shown) break;
    }
    return { visible: shown > 0, unsure: shown === 0 && maybe > 0, onlyTapped: shown === 0 && inside > 0, present, why, at };
  }

  async isVisible(page, target) {
    return (await this.visibility(page, target)).visible;
  }

  async close() {
    await this.browser.close().catch(() => {});
  }
}
