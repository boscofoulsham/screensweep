import { UsageError } from './util.js';

export const SCHEMES = ['light', 'dark'];
export const TEXT_SIZES = ['default-text', 'large-text'];
export const DEFAULT_VIEWPORTS = {
  small: { width: 375, height: 667 }, // iPhone SE (2nd/3rd gen) in CSS px
  large: { width: 430, height: 932 }, // iPhone 14/15/16 Plus/Pro Max class in CSS px
};

/**
 * Build the state matrix (colour scheme x viewport x text size).
 * `filter` is a list of tokens such as ["dark"], ["light", "small"] or full ids ("dark/small/large-text").
 * For each axis, if any of its tokens appear in the filter, that axis is limited to those tokens.
 */
export function buildStates({ viewports = DEFAULT_VIEWPORTS, filter = [] } = {}) {
  const vpNames = Object.keys(viewports);
  const tokens = filter.map((t) => String(t).trim()).filter(Boolean);
  const fullIds = tokens.filter((t) => t.includes('/'));
  const plain = tokens.filter((t) => !t.includes('/'));
  const known = new Set([...SCHEMES, ...TEXT_SIZES, ...vpNames]);
  for (const t of plain) {
    if (!known.has(t)) {
      throw new UsageError(
        `Unknown state "${t}". Use any of: ${[...SCHEMES, ...vpNames, ...TEXT_SIZES].join(', ')} (or a full id like dark/small/large-text).`,
      );
    }
  }
  const pick = (axis) => {
    const chosen = axis.filter((v) => plain.includes(v));
    return chosen.length ? chosen : axis;
  };
  let states = [];
  for (const scheme of pick(SCHEMES)) {
    for (const vp of pick(vpNames)) {
      for (const text of pick(TEXT_SIZES)) {
        states.push(makeState(scheme, vp, text, viewports[vp]));
      }
    }
  }
  if (fullIds.length) {
    const all = [];
    for (const scheme of SCHEMES) for (const vp of vpNames) for (const text of TEXT_SIZES) all.push(makeState(scheme, vp, text, viewports[vp]));
    const byId = new Map(all.map((s) => [s.id, s]));
    const extra = [];
    for (const id of fullIds) {
      if (!byId.has(id)) throw new UsageError(`Unknown state id "${id}". Example: light/small/default-text`);
      extra.push(byId.get(id));
    }
    states = plain.length ? [...states, ...extra.filter((s) => !states.some((x) => x.id === s.id))] : extra;
  }
  return states;
}

export function makeState(scheme, viewportName, text, viewport) {
  return {
    id: `${scheme}/${viewportName}/${text}`,
    key: `${scheme}-${viewportName}-${text}`,
    scheme,
    viewportName,
    viewport,
    largeText: text === 'large-text',
  };
}
