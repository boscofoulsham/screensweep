// Optional --judge mode: ask Claude to look at screenshots and point out extra UX problems, as `judge` notes
// (another model's opinion: no severity, no effect on the exit code).
// Off by default; only runs when you pass --judge and ANTHROPIC_API_KEY is set.
// Messages API: https://platform.claude.com/docs/en/api/messages/create
//   POST https://api.anthropic.com/v1/messages, headers "Authorization: Bearer <key>" (x-api-key is the
//   legacy fallback, https://platform.claude.com/docs/en/api/overview) and "anthropic-version".
// Image content block format: https://platform.claude.com/docs/en/build-with-claude/vision
//   {"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}, max 8000×8000 px.
// API versions: https://platform.claude.com/docs/en/api/versioning
import fs from 'node:fs';
import { readPng } from './visual.js';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
const MAX_SIDE = 7900;

export function buildPrompt(screen, issues) {
  const found = issues.length
    ? issues.map((i) => `- ${i.check}: ${i.message}`).join('\n')
    : '- none';
  return [
    `This is a screenshot of one screen of a mobile app (route ${screen.path}, state ${screen.state}: colour scheme / phone size / text size).`,
    'Automated checks already reported these issues on it:',
    found,
    'Look for other UI or UX problems a careful human tester would flag: misaligned or cramped layout, truncated or hard-to-read text, inconsistent styling, confusing labels, missing feedback, elements that look broken.',
    'Do not repeat the issues above. Do not comment on content or branding choices.',
    'Reply with only a JSON array (no prose), at most 5 items, each {"observed": "what you see and where on the screen, in one or two sentences"}. Reply [] if you see nothing else.',
  ].join('\n');
}

/** Pull the first JSON array out of the model's reply and keep only well-formed items. */
export function parseJudgeReply(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data
    .map((d) => (d && typeof d.observed === 'string' ? d.observed : d && typeof d.message === 'string' ? d.message : ''))
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((t) => ({ observed: t.slice(0, 400) }));
}

/** Pick which screens to send: one per route in the first state first, then the rest. */
export function pickScreens(screens, max) {
  const routeScreens = screens.filter((s) => !s.screen.startsWith('flow:'));
  const firstState = routeScreens[0]?.state;
  const primary = routeScreens.filter((s) => s.state === firstState);
  const rest = routeScreens.filter((s) => s.state !== firstState);
  return [...primary, ...rest].slice(0, max);
}

/**
 * @returns {Promise<{notes: object[], messages: string[]}>} judge notes, and messages about the run itself
 */
export async function judgeScreens({ screens, issues, config, apiKey, fetchImpl = fetch }) {
  const out = [];
  const notes = []; // messages about the judge run (failures, skipped screens)
  for (const screen of pickScreens(screens, config.judge.maxScreens)) {
    const png = readPng(screen.screenshot);
    if (png.width > MAX_SIDE || png.height > MAX_SIDE) {
      notes.push(`judge: skipped ${screen.screen} [${screen.state}], screenshot is ${png.width}×${png.height} px (API limit 8000)`);
      continue;
    }
    const own = issues.filter((i) => i.screen === screen.screen && i.state === screen.state);
    const body = {
      model: config.judge.model,
      max_tokens: config.judge.maxTokens,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: fs.readFileSync(screen.screenshot).toString('base64') } },
            { type: 'text', text: buildPrompt(screen, own) },
          ],
        },
      ],
    };
    let res;
    try {
      res = await fetchImpl(API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'anthropic-version': API_VERSION },
        body: JSON.stringify(body),
      });
    } catch (e) {
      notes.push(`judge: request failed for ${screen.screen} [${screen.state}]: ${e.message}`);
      continue;
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json())?.error?.message ?? '';
      } catch {
        /* ignore */
      }
      notes.push(`judge: API returned ${res.status} for ${screen.screen} [${screen.state}]${detail ? `: ${detail}` : ''}`);
      if (res.status === 401 || res.status === 403) break;
      continue;
    }
    const data = await res.json();
    if (data.stop_reason === 'max_tokens') {
      notes.push(`judge: the reply for ${screen.screen} [${screen.state}] was cut off at ${config.judge.maxTokens} tokens (raise judge.maxTokens); any findings in it may be missing`);
    }
    const text = (data.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    parseJudgeReply(text).forEach((j, n) => {
      out.push({
        kind: 'judge',
        observed: `${j.observed} (seen by ${config.judge.model}, which can be wrong)`,
        selector: null,
        text: null,
        key: `judge|${n}|${j.observed.slice(0, 60)}`,
        screen: screen.screen,
        path: screen.path,
        stateId: screen.state,
        evidence: { screenshot: screen.screenshot },
      });
    });
  }
  return { notes: out, messages: notes };
}
