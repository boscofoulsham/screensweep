import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { discoverRoutes, findAppDir, fileToPattern, isRouteFile, fillPattern, patternParams } from '../src/routes.js';
import { ROOT, tmpDir } from './helpers.js';

const TREE = path.join(ROOT, 'examples', 'expo-app-tree');

test('discovers Expo Router screens from the fixture tree', () => {
  const appDir = findAppDir(TREE);
  assert.equal(appDir, path.join(TREE, 'app'));
  const { routes, skipped } = discoverRoutes(appDir);
  assert.deepEqual(
    routes.map((r) => r.route),
    ['/', '/friends', '/quiz', '/settings', '/settings/notifications', '/sign-in'],
  );
  assert.deepEqual(skipped.map((s) => s.pattern).sort(), ['/docs/[...slug]', '/user/[id]']);
  assert.match(skipped.find((s) => s.pattern === '/user/[id]').reason, /\[id\]/);
});

test('dynamic routes use sample params, keyed by pattern or by name', () => {
  const appDir = path.join(TREE, 'app');
  const { routes, skipped } = discoverRoutes(appDir, { '/user/[id]': { id: '42' }, slug: ['guides', 'intro'] });
  assert.ok(routes.some((r) => r.route === '/user/42' && r.pattern === '/user/[id]'));
  assert.ok(routes.some((r) => r.route === '/docs/guides/intro'));
  assert.equal(skipped.length, 0);
});

test('special files, layouts, API routes and non-code files are not screens', () => {
  for (const f of ['_layout.tsx', '+not-found.tsx', '+html.tsx', '+native-intent.ts', '+middleware.ts', 'hello+api.ts', 'types.d.ts', 'README.md', 'logo.png']) {
    assert.equal(isRouteFile(f), false, f);
  }
  for (const f of ['index.tsx', 'about.js', 'about.jsx', 'about.ts', 'about.web.tsx', '[id].tsx']) assert.equal(isRouteFile(f), true, f);
});

test('fileToPattern drops groups and index, keeps dynamic segments', () => {
  assert.equal(fileToPattern('(tabs)/index.tsx'), '/');
  assert.equal(fileToPattern('(tabs)/(inner)/profile.tsx'), '/profile');
  assert.equal(fileToPattern('settings/index.tsx'), '/settings');
  assert.equal(fileToPattern('user/[id].tsx'), '/user/[id]');
  assert.equal(fileToPattern('about.ios.tsx'), '/about');
  assert.deepEqual(patternParams('/a/[id]/[...rest]'), ['id', '...rest']);
  assert.equal(fillPattern('/u/[id]', { id: 'a b' }), '/u/a%20b');
  assert.equal(fillPattern('/u/[id]', { id: '' }), null);
  assert.equal(fillPattern('/u/[id]', {}), null);
});

test('src/app takes precedence over app/, and no app dir returns null', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'app'));
  fs.mkdirSync(path.join(dir, 'src', 'app'), { recursive: true });
  assert.equal(findAppDir(dir), path.join(dir, 'src', 'app'));
  assert.equal(findAppDir(tmpDir()), null);
});
