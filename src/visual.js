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

/** Is enough of `rect` (CSS px) inside the screenshot for a crop to show it? 16 px of it each way, or all of it. */
export function inPicture(png, rect, scale = 1) {
  const part = (a, len, max) => Math.min(a + len, max / scale) - Math.max(a, 0) >= Math.min(len, 16) - 0.5;
  return rect.w >= 1 && rect.h >= 1 && part(rect.x, rect.w, png.width) && part(rect.y, rect.h, png.height);
}

/**
 * For something off the screen: the screen (full width, at most `height` CSS px, the end nearest to it) with a red
 * arrow at the edge, pointing to where `rect` is.
 */
export function markOffscreen(png, rect, { scale = 1, height = 932 } = {}) {
  const h = Math.min(png.height, Math.round(height * scale));
  const cx = (rect.x + rect.w / 2) * scale;
  const cy = (rect.y + rect.h / 2) * scale;
  const top = Math.max(0, Math.min(png.height - h, Math.round(cy - h / 2)));
  const out = new PNG({ width: png.width, height: h });
  PNG.bitblt(png, out, 0, top, png.width, h, 0, 0);
  const len = Math.round(28 * scale);
  const clamp = (v, max) => Math.round(Math.max(len, Math.min(max - 1 - len, v)));
  // How far off each way; the arrow points along the larger.
  const dx = rect.x * scale + rect.w * scale > png.width ? cx - png.width : rect.x < 0 ? cx : 0;
  const dy = rect.y * scale + rect.h * scale > png.height ? cy - png.height : rect.y < 0 ? cy : 0;
  const side = Math.abs(dx) > Math.abs(dy);
  const far = (side ? rect.x : rect.y) >= 0;
  const max = side ? out.width : out.height;
  const mid = side ? clamp(cy - top, out.height) : clamp(cx, out.width);
  for (let k = 0; k < len; k++) {
    // A solid triangle: its tip on the edge, as wide as it is long.
    const along = far ? max - 1 - k : k;
    for (let w = -Math.round(k / 2); w <= Math.round(k / 2); w++) {
      const [x, y] = side ? [along, mid + w] : [mid + w, along];
      if (x < 0 || y < 0 || x >= out.width || y >= out.height) continue;
      const i = (y * out.width + x) * 4;
      out.data.set([230, 0, 60, 255], i);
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
