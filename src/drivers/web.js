// Web driver: Playwright (playwright-core, no bundled browser download) driving Chrome.
// Playwright API: https://playwright.dev/docs/api/class-browsertype#browser-type-launch
// Large text uses the DevTools protocol method Page.setFontSizes to raise the default font size:
//   https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-setFontSizes
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { timelineInit, textScaleInit, domQuietFor, busyState, collectSnapshot, pageNow, readTimeline, readIdentity, readChanges, fontsReady, rankTargets, countShown, lastInput, readStep, useCandidate } from '../inpage.js';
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
const compareScores = (a, b) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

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
    const track = { events: [], inflight: new Set(), lastNet: Date.now(), navs: [] };
    page.__ss = track;
    // Every main-frame navigation (including history.pushState and redirects), for redirect-loop detection.
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) track.navs.push({ t: Date.now(), url: f.url() });
    });
    page.on('domcontentloaded', () => {
      track.lastTappedBefore = []; // a new document: the tapped control is gone
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const loc = msg.location();
        // Chrome fetches /favicon.ico by itself, once per context and at a time of its choosing; a missing
        // one is not an app error and would make results depend on timing, so it is left out.
        if (loc && /\/favicon\.ico(\?|$)/.test(loc.url || '')) return;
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
    page.on('requestfailed', done);
    return page;
  }

  /** Take (and clear) the console events gathered since the last call. */
  takeEvents(page) {
    const e = page.__ss.events;
    page.__ss.events = [];
    return e;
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
      const b = await page.evaluate(busyState).catch(() => ({ busy: null, spinner: null }));
      busy = b.busy;
      const spinnerOk = !b.spinner || Date.now() - start >= spinnerTimeout;
      // Every state gets the same minimum time after navigation, so a CSS-only placeholder that
      // causes no DOM churn is not captured in one state and missed in another.
      const longEnough = Date.now() - from >= minWait;
      if (domQuiet && netQuiet && !b.busy && spinnerOk && longEnough) return { settled: true, busy: null };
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

  async now(page) {
    return page.evaluate(pageNow);
  }

  /** One round trip for a flow step's bookkeeping (see readStep in inpage.js). */
  async stepState(page, opts = {}) {
    return page.evaluate(readStep, opts);
  }

  /** When the current document's load event finished (page clock), or null. */
  async loadTime(page) {
    return page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      return n && n.loadEventEnd > 0 ? Math.round(performance.timeOrigin + n.loadEventEnd) : null;
    });
  }

  /** When the page last received real input (page clock), or 0. */
  async inputTime(page) {
    return page.evaluate(lastInput);
  }

  async timeline(page) {
    return page.evaluate(readTimeline);
  }

  async identityParts(page) {
    return page.evaluate(readIdentity);
  }

  /** {changes, docId, path}: a count of DOM changes other than inline styles (see timelineInit). */
  async changes(page) {
    return page.evaluate(readChanges);
  }

  /** What covers a target now (after Playwright scrolled it into view), from the in-page hit test. */
  async coverOf(loc) {
    const r = await loc.evaluateAll(rankTargets).catch(() => []);
    return r.find((x) => x && x.coveredBy)?.coveredBy ?? null;
  }

  async snapshot(page) {
    return page.evaluate(collectSnapshot);
  }

  async screenshot(page) {
    return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  }

  /**
   * Resolve a flow target to a Playwright locator, or null.
   * Every match is ranked in the page (rankTargets): matches inside `inert`, `aria-hidden` or `hidden`
   * subtrees are skipped; then the best is one on screen and on top at its centre, then one reachable by
   * scrolling, then a covered one, then one parked off-screen to the side. Ties go to the more exact
   * candidate (exact text before substring), then to a control over plain text, then to document order.
   * `page.__ss.lastLocate` keeps what was found out about the chosen match (what covers it, if anything).
   */
  async locate(page, target, { prep = false } = {}) {
    const candidates = [];
    if (target.testID) candidates.push(page.getByTestId(target.testID));
    if (target.role) candidates.push(page.getByRole(target.role, target.name ? { name: target.name, exact: target.exact ?? false } : {}));
    if (target.label) candidates.push(page.getByLabel(target.label, { exact: target.exact ?? false }));
    if (target.placeholder) candidates.push(page.getByPlaceholder(target.placeholder, { exact: target.exact ?? false }));
    if (target.selector) candidates.push(page.locator(target.selector));
    if (target.field) {
      candidates.push(page.getByLabel(target.field), page.getByPlaceholder(target.field), page.getByTestId(target.field));
    }
    let exactAt = -1;
    if (target.text) {
      if (target.exact !== false) {
        exactAt = candidates.length;
        candidates.push(page.getByText(target.text, { exact: true }));
      }
      if (target.exact !== true) candidates.push(page.getByText(target.text));
    }
    let best = null;
    let hidden = 0;
    let last = -1;
    for (let ci = 0; ci < candidates.length; ci++) {
      const v = candidates[ci].filter({ visible: true });
      let ranked;
      try {
        ranked = await v.evaluateAll(rankTargets, prep ? ci : null);
        last = ci;
      } catch (e) {
        if (!STALE.test(e.message)) throw e;
        continue; // the page navigated while we looked: try again on the next poll
      }
      for (const r of ranked) {
        if (r.skip) {
          hidden++;
          continue;
        }
        // An exact text match anywhere it can be reached (on the screen, or by scrolling, a horizontal tab strip
        // included) beats a partial match on the screen ("All" is not the "Walls" tab); only a match parked
        // off the screen (tier 3) ranks after the others.
        const score = target.text ? [r.tier === 3 ? 1 : 0, ci, r.tier, r.interactive ? 0 : 1, r.index] : [r.tier, ci, r.interactive ? 0 : 1, r.index];
        if (!best || compareScores(score, best.score) < 0) best = { score, loc: v.nth(r.index), info: r, ci };
      }
      // An exact match that can be reached is the one: no need to look for partial ones.
      if (ci === exactAt && best && best.info.tier !== 3) break;
    }
    if (page.__ss) page.__ss.lastLocate = best ? best.info : { hidden };
    if (prep && best) {
      // rankTargets remembered the best match of each set it looked at; the last one looked at is the tapped one
      // unless the best came from an earlier set (rare: a target with several kinds of selector).
      if (best.ci !== last) await page.evaluate(useCandidate, best.ci).catch(() => {});
      best.loc.__prep = best.info.prep || null;
    }
    return best ? best.loc : null;
  }

  async waitForTarget(page, target, timeout, opts) {
    const end = Date.now() + timeout;
    for (;;) {
      const loc = await this.locate(page, target, opts);
      if (loc || Date.now() > end) return loc;
      await sleep(40);
    }
  }

  /**
   * For `expect`: is the target visible? Text targets match by `target.match`:
   * "word" (default: case-sensitive, whole words, anywhere in an element's text), "exact" (the
   * element's whole text, whitespace normalised) or "substring" (case-insensitive, anywhere).
   * Text inside the control the flow last tapped does not count if that control already showed it
   * before the tap (a "Set vegetarian" button must not satisfy an expect for "vegetarian"); text the
   * control gained because of the tap ("Follow" → "Following", "✓ Correct" in the chosen answer) counts.
   */
  async isVisible(page, target) {
    return (await this.visibility(page, target)).visible;
  }

  /**
   * {visible, onlyTapped}: `onlyTapped` is true when the text is not visible only because every match is
   * inside the just-tapped control, which showed that text before the tap (see isVisible).
   */
  async visibility(page, target) {
    if (!target.text) {
      const loc = await this.locate(page, target);
      if (!loc) return { visible: false, onlyTapped: false };
      const r = await loc.evaluateAll(countShown, null).catch((e) => {
        if (!STALE.test(e.message)) throw e;
        return { all: 0, present: 0 };
      });
      return { visible: r.all > 0, onlyTapped: false, offScreen: r.all === 0 && r.present > 0 };
    }
    const mode = target.match || 'word';
    let loc;
    if (mode === 'exact') loc = page.getByText(target.text, { exact: true });
    else if (mode === 'substring') loc = page.getByText(target.text);
    else loc = page.getByText(wordRegExp(target.text));
    const before = page.__ss.lastTappedBefore || [];
    // The tapped control is remembered inside the page (a new document forgets it by itself).
    let r;
    try {
      r = await loc.filter({ visible: true }).evaluateAll(countShown, before.some((t) => textMatches(target, t)));
    } catch (e) {
      // The page navigated while we looked: not visible yet (the next poll looks again).
      if (!STALE.test(e.message)) throw e;
      return { visible: false, onlyTapped: false, offScreen: false };
    }
    const n = r.all - r.inside;
    // `offScreen`: rendered in the page, but not on the screen (parked off it, clipped away, covered).
    return { visible: n > 0, onlyTapped: n === 0 && r.inside > 0, offScreen: r.all === 0 && r.present > 0 };
  }

  /**
   * Remember the control a flow is about to tap and the text it shows before the tap (see isVisible).
   * `lastTappedText` is its label, so the timeline can treat the label changing as button feedback.
   */
  /**
   * Tap a target found with locate(…, {prep: true}). When it was on the screen, still, enabled and on top at its
   * centre (checked by rankTargets in the same call, which also remembered it for visibility()), the tap is sent
   * straight there; otherwise Playwright's tap waits for it to be actionable (scrolling it into view first).
   */
  async tap(page, loc, timeout) {
    const info = loc.__prep || null;
    page.__ss.lastTappedBefore = info ? info.texts : [];
    page.__ss.lastTappedText = info ? info.texts[0] || '' : '';
    page.__ss.lastTappedNative = info ? info.native : false;
    if (info && info.ok) await page.touchscreen.tap(info.x, info.y);
    else await loc.tap({ timeout });
  }

  async close() {
    await this.browser.close().catch(() => {});
  }
}
