// Web driver: Playwright (playwright-core, no bundled browser download) driving Chrome.
// Playwright API: https://playwright.dev/docs/api/class-browsertype#browser-type-launch
// Large text uses the DevTools protocol method Page.setFontSizes to raise the default font size:
//   https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-setFontSizes
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { timelineInit, textScaleInit, domQuietFor, busyState, collectSnapshot, remeasure, offAfterScroll, toTop, closeLook, readTimeline, readIdentity, fontsReady, rememberTap, whereIs, readStep, readChanges } from '../inpage.js';
import { UsageError, sleep, truncate } from '../util.js';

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

// Roles a person acts on: the first thing a plain string target is looked for among.
const INTERACTIVE = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem'];
const any = (locators) => locators.reduce((a, b) => a.or(b));

/** Playwright's own reason for a failed step, from its error: the last thing its log saw, without the retries. */
export function playwrightReason(err) {
  // eslint-disable-next-line no-control-regex
  const lines = String(err?.message ?? err).replace(/\x1b\[\d+m/g, '').split('\n').map((l) => l.trim().replace(/^- /, ''));
  const seen = lines.filter((l) => /intercepts pointer events|element (is|was) (?!visible)|outside of the viewport|resolved to visible/.test(l));
  return truncate(seen.pop()?.replace(/^\d+ × /, '') ?? lines[0].replace(/^[a-zA-Z]+\.[a-zA-Z]+: (Error: )?/, ''), 200);
}

/** The elements Playwright lists when a target matches more than one, or null for any other error. */
export function ambiguous(err) {
  if (!/strict mode violation/.test(err?.message)) return null;
  return [...err.message.matchAll(/^\s+\d+\) (.*)$/gm)].map((m) => truncate(m[1], 160));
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
    const track = { events: [], requests: [], dialogs: [], inflight: new Set(), lastNet: Date.now(), navs: [] };
    page.__ss = track;
    // Every main-frame navigation (including history.pushState and redirects), for redirect-loop detection.
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) track.navs.push({ t: Date.now(), url: f.url() });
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
   * The Playwright locators for a target, visible elements only. A plain string has three, in the documented order:
   * the accessible name of an interactive role, a label or placeholder, then text. Every one matches exactly.
   */
  locators(page, t, visibleOnly = true) {
    const exact = { exact: true };
    const one = () => {
      if (t.testID) return page.getByTestId(t.testID);
      if (t.role) return page.getByRole(t.role, t.name ? { name: t.name, exact: true } : {});
      if (t.label) return page.getByLabel(t.label, exact);
      if (t.placeholder) return page.getByPlaceholder(t.placeholder, exact);
      if (t.selector) return page.locator(t.selector);
      return page.getByText(t.text, exact);
    };
    const kinds = t.plain
      ? [any(INTERACTIVE.map((r) => page.getByRole(r, { name: t.plain, exact: true }))), page.getByLabel(t.plain, exact).or(page.getByPlaceholder(t.plain, exact)), page.getByText(t.plain, exact)]
      : [one()];
    return kinds.map((k) => (visibleOnly ? k.filter({ visible: true }) : k)).map((k) => (t.nth === undefined ? k : k.nth(t.nth)));
  }

  /** Wait until something matching the target is visible, then give the locator of the first kind that matches. */
  async find(page, target, timeout) {
    const kinds = this.locators(page, target);
    await any(kinds).first().waitFor({ timeout });
    for (const k of kinds) if (await k.count()) return k;
    return kinds[0];
  }

  /** Wait until nothing (or, with `state: 'visible'`, something) matching the target is visible. */
  async waitFor(page, target, state, timeout) {
    await any(this.locators(page, target)).first().waitFor({ state, timeout });
  }

  async isVisible(page, target) {
    return any(this.locators(page, target)).first().isVisible();
  }

  /**
   * When nothing visible matched, for the message only: how many matches are `hidden`, and what the flow may have
   * meant (`close`).
   */
  async near(page, t) {
    const words = t.plain ?? t.text;
    const close = [];
    if (words) {
      const part = await page.getByText(words).or(page.getByLabel(words)).filter({ visible: true }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.innerText).filter(Boolean));
      if (part.length) close.push(`a target matches whole, and this only contains it: ${[...new Set(part)].slice(0, 3).map((p) => `"${truncate(p)}"`).join(', ')} (to match a part: {"selector": "text=${words}"})`);
    }
    if (t.plain && (await page.getByTestId(t.plain).count())) close.push(`it is a testID here: write {"testID": "${t.plain}"}`);
    for (const f of page.frames()) if (f !== page.mainFrame() && (await any(this.locators(f, t)).count())) close.push('it is inside an iframe, where steps do not look');
    return { hidden: await any(this.locators(page, t, false)).count(), close };
  }

  /** Click the element, having first noted what is needed for the notes about this tap (page.__ss.tapped). */
  async tap(page, locator, left) {
    page.__ss.tapped = await locator.evaluate(rememberTap, null, { timeout: left() });
    await locator.click({ timeout: left() });
  }

  async where(locator) {
    return locator.evaluate(whereIs, null, { timeout: 500 }).catch(() => null);
  }

  async close() {
    await this.browser.close().catch(() => {});
  }
}
