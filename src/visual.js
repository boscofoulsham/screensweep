// Screenshot helpers: crops with a highlight box, and pixel diffs against a baseline.
// pixelmatch: https://github.com/mapbox/pixelmatch  pngjs: https://github.com/pngjs/pngjs
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

export function readPng(bufOrPath) {
  const buf = Buffer.isBuffer(bufOrPath) ? bufOrPath : fs.readFileSync(bufOrPath);
  return PNG.sync.read(buf);
}

export function writePng(file, png) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, PNG.sync.write(png));
}

/**
 * Crop `rect` (CSS px) out of a screenshot, with `pad` CSS px around it, and draw a red box
 * around the rect so a person or an agent can see exactly what the issue points at.
 */
export function cropWithBox(png, rect, { scale = 1, pad = 24, maxHeight = 800 } = {}) {
  const r = {
    x: Math.round(rect.x * scale),
    y: Math.round(rect.y * scale),
    w: Math.max(1, Math.round(rect.w * scale)),
    h: Math.max(1, Math.round(rect.h * scale)),
  };
  const p = Math.round(pad * scale);
  const x0 = Math.max(0, Math.min(png.width - 1, r.x - p));
  const y0 = Math.max(0, Math.min(png.height - 1, r.y - p));
  const x1 = Math.max(x0 + 1, Math.min(png.width, r.x + r.w + p));
  const y1 = Math.max(y0 + 1, Math.min(png.height, r.y + r.h + p, y0 + maxHeight * scale));
  const out = new PNG({ width: x1 - x0, height: y1 - y0 });
  PNG.bitblt(png, out, x0, y0, out.width, out.height, 0, 0);
  const t = Math.max(2, Math.round(2 * scale));
  const set = (x, y) => {
    if (x < 0 || y < 0 || x >= out.width || y >= out.height) return;
    const i = (y * out.width + x) * 4;
    out.data[i] = 230;
    out.data[i + 1] = 0;
    out.data[i + 2] = 60;
    out.data[i + 3] = 255;
  };
  const bx0 = r.x - x0 - t;
  const by0 = r.y - y0 - t;
  const bx1 = r.x + r.w - x0 + t - 1;
  const by1 = r.y + r.h - y0 + t - 1;
  for (let k = 0; k < t; k++) {
    for (let x = bx0; x <= bx1; x++) {
      set(x, by0 + k);
      set(x, by1 - k);
    }
    for (let y = by0; y <= by1; y++) {
      set(bx0 + k, y);
      set(bx1 - k, y);
    }
  }
  return out;
}

/**
 * Compare two screenshots. Returns {sizeChanged, ratio, diffPixels, diffPng}.
 * `threshold` is pixelmatch's per-pixel colour distance (0..1).
 */
export function diffPngs(a, b, { threshold = 0.1 } = {}) {
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeChanged: true, ratio: 1, diffPixels: null, diffPng: null, from: [a.width, a.height], to: [b.width, b.height] };
  }
  const diffPng = new PNG({ width: a.width, height: a.height });
  const diffPixels = pixelmatch(a.data, b.data, diffPng.data, a.width, a.height, { threshold, includeAA: false });
  return { sizeChanged: false, ratio: diffPixels / (a.width * a.height), diffPixels, diffPng };
}

/** Bounding box (in image px) of the red pixels pixelmatch writes for differences. */
export function diffBounds(diffPng) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -1,
    y1 = -1;
  const { width, height, data } = diffPng;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Are two frames the same within a tolerance? Used by the image-only (iOS) flicker check. */
export function framesMatch(a, b, { threshold = 0.1, maxRatio = 0.001 } = {}) {
  const d = diffPngs(a, b, { threshold });
  return !d.sizeChanged && d.ratio <= maxRatio;
}
