// Expo Router route discovery from the file system.
//
// Conventions implemented (Expo docs, checked 2026-12-03):
//   - index files are the default route of their directory, "(group)" folders do not appear in the URL,
//     "[param]" is a dynamic segment, "_layout" files are layouts, "+not-found", "+html",
//     "+native-intent" and "+middleware" are special files, not screens:
//       https://docs.expo.dev/router/basics/notation/
//   - "[...rest]" is a catch-all segment whose value is an array of segments:
//       https://docs.expo.dev/router/reference/url-parameters/
//   - API routes are files with a "+api" suffix (e.g. hello+api.ts) and are not screens:
//       https://docs.expo.dev/router/reference/api-routes/
//   - src/app takes precedence over a root app/ directory, and only src/app is used when both exist:
//       https://docs.expo.dev/router/reference/src-directory/
//   - Platform-specific route files (about.web.tsx) need a non-platform version, so they collapse into it:
//       https://docs.expo.dev/router/advanced/platform-specific-modules/
import fs from 'node:fs';
import path from 'node:path';

const ROUTE_EXT = /\.(tsx|ts|jsx|js)$/;
const PLATFORM_EXT = /\.(web|ios|android|native)$/;

/** Find the Expo Router app directory for a project root, or null. */
export function findAppDir(root) {
  for (const rel of ['src/app', 'app']) {
    const dir = path.join(root, rel);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  }
  return null;
}

/** Is this file/dir name a screen route? Returns false for layouts, special "+" files and API routes. */
export function isRouteFile(name) {
  if (!ROUTE_EXT.test(name) || name.endsWith('.d.ts')) return false;
  const base = name.replace(ROUTE_EXT, '').replace(PLATFORM_EXT, '');
  if (base === '_layout') return false;
  if (base.startsWith('+')) return false; // +not-found, +html, +native-intent, +middleware
  if (base.endsWith('+api')) return false; // API routes
  return true;
}

/**
 * Turn a path relative to the app dir ("(tabs)/user/[id].tsx") into a route pattern ("/user/[id]").
 */
export function fileToPattern(rel) {
  const parts = rel.split(/[\\/]/);
  const file = parts.pop().replace(ROUTE_EXT, '').replace(PLATFORM_EXT, '');
  const segs = [...parts, file].filter((s) => !/^\(.*\)$/.test(s)); // drop (group) folders
  if (segs[segs.length - 1] === 'index') segs.pop();
  return `/${segs.join('/')}`;
}

/** Names of the dynamic params in a pattern: "/u/[id]/[...rest]" -> ["id", "...rest"]. */
export function patternParams(pattern) {
  return [...pattern.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
}

/**
 * Fill a pattern's params from config. `params` may be keyed by the full pattern
 * ({"/user/[id]": {"id": "42"}}) or by param name ({"id": "42"}).
 * Returns null when a param has no sample value.
 */
export function fillPattern(pattern, params = {}) {
  const own = params[pattern] && typeof params[pattern] === 'object' ? params[pattern] : {};
  let missing = false;
  const route = pattern.replace(/\[([^\]]+)\]/g, (_, name) => {
    const key = name.replace(/^\.\.\./, '');
    let v = own[key] ?? own[name] ?? params[key] ?? params[name];
    if (Array.isArray(v)) v = v.join('/');
    if (v === undefined || v === null || typeof v === 'object' || String(v) === '') {
      missing = true;
      return '';
    }
    const str = String(v);
    return name.startsWith('...') ? str.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(str);
  });
  return missing ? null : route;
}

function walk(dir, base, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile() && isRouteFile(e.name)) out.push(path.relative(base, full));
  }
}

/**
 * Discover screen routes in an Expo Router app directory.
 * @returns {{routes: {route: string, pattern: string, file: string}[], skipped: {pattern: string, file: string, reason: string}[]}}
 */
export function discoverRoutes(appDir, params = {}) {
  const files = [];
  walk(appDir, appDir, files);
  const seen = new Set();
  const routes = [];
  const skipped = [];
  for (const file of files) {
    const pattern = fileToPattern(file);
    const names = patternParams(pattern);
    let route = pattern;
    if (names.length) {
      route = fillPattern(pattern, params);
      if (route === null) {
        skipped.push({
          pattern,
          file,
          reason: `dynamic route needs a sample value for ${names.map((n) => `[${n}]`).join(', ')} in "params"`,
        });
        continue;
      }
    }
    if (seen.has(route)) continue;
    seen.add(route);
    routes.push({ route, pattern, file });
  }
  routes.sort((a, b) => (a.route === '/' ? -1 : b.route === '/' ? 1 : a.route.localeCompare(b.route)));
  return { routes, skipped };
}
