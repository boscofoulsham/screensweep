// Web driver: Playwright (playwright-core, no bundled browser download) driving Chrome.
// Playwright API: https://playwright.dev/docs/api/class-browsertype#browser-type-launch
// Large text uses the DevTools protocol method Page.setFontSizes to raise the default font size:
//   https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-setFontSizes
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { timelineInit, textScaleInit, domQuietFor, busyState, collectSnapshot, pageNow, readTimeline, readIdentity, fontsReady } from '../inpage.js';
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
      track.lastTapped = null; // a new document: the old element handle is gone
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

  async timeline(page) {
    return page.evaluate(readTimeline);
  }

  async identityParts(page) {
    return page.evaluate(readIdentity);
  }

  async snapshot(page) {
    return page.evaluate(collectSnapshot);
  }

  async screenshot(page) {
    return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  }

  /** Resolve a flow target to a Playwright locator; first visible match wins. */
  async locate(page, target) {
    const candidates = [];
    if (target.testID) candidates.push(page.getByTestId(target.testID));
    if (target.role) candidates.push(page.getByRole(target.role, target.name ? { name: target.name, exact: target.exact ?? false } : {}));
    if (target.label) candidates.push(page.getByLabel(target.label, { exact: target.exact ?? false }));
    if (target.placeholder) candidates.push(page.getByPlaceholder(target.placeholder, { exact: target.exact ?? false }));
    if (target.selector) candidates.push(page.locator(target.selector));
    if (target.field) {
      candidates.push(page.getByLabel(target.field), page.getByPlaceholder(target.field), page.getByTestId(target.field));
    }
    if (target.text) {
      if (target.exact !== false) candidates.push(page.getByText(target.text, { exact: true }));
      if (target.exact !== true) candidates.push(page.getByText(target.text));
    }
    for (const c of candidates) {
      const v = c.filter({ visible: true });
      if ((await v.count()) > 0) return v.first();
    }
    return null;
  }

  async waitForTarget(page, target, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const loc = await this.locate(page, target);
      if (loc || Date.now() > end) return loc;
      await sleep(100);
    }
  }

  /**
   * For `expect`: is the target visible? Text targets match by `target.match`:
   * "word" (default: case-sensitive, whole words, anywhere in an element's text), "exact" (the
   * element's whole text, whitespace normalised) or "substring" (case-insensitive, anywhere).
   * Text inside the control the flow last tapped never counts (a "Set vegetarian" button must not
   * satisfy an expect for "Vegetarian").
   */
  async isVisible(page, target) {
    if (!target.text) return (await this.locate(page, target)) !== null;
    const mode = target.match || 'word';
    let loc;
    if (mode === 'exact') loc = page.getByText(target.text, { exact: true });
    else if (mode === 'substring') loc = page.getByText(target.text);
    else loc = page.getByText(wordRegExp(target.text));
    const count = (t) =>
      loc.filter({ visible: true }).evaluateAll((els, h) => els.filter((e) => !(h && h.isConnected && (h === e || h.contains(e)))).length, t);
    let n;
    try {
      n = await count(page.__ss.lastTapped || null);
    } catch (e) {
      // Only a stale handle (the tapped element belonged to a previous document) is expected here;
      // anything else is a real error and must not turn into "not visible".
      if (!/disposed|not attached|Execution context was destroyed|Target page, context or browser has been closed|Cannot find context/i.test(e.message)) throw e;
      page.__ss.lastTapped = null;
      n = await count(null);
    }
    return n > 0;
  }

  /** Remember the element a flow is about to tap (see isVisible). */
  async rememberTap(page, loc) {
    page.__ss.lastTapped = await loc.elementHandle().catch(() => null);
    page.__ss.lastTappedText = await loc.evaluate((e) => (e.closest('button,a,[role="button"]') || e).innerText.replace(/\s+/g, ' ').trim()).catch(() => '');
  }

  async close() {
    await this.browser.close().catch(() => {});
  }
}
