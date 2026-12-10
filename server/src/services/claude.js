import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSetting } from '../db.js';

// Internal endpoint used by Claude Code's `/usage` command. It reports the
// subscription (Pro/Max) utilization of the rolling 5-hour session window and
// the weekly windows. Not an official, documented API — may change.
const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CLAUDE_OAUTH_BETA = 'oauth-2025-04-20';

// The endpoint is rate limited; cache results so frequent dashboard refreshes
// don't hammer it.
const CACHE_MS = 120_000;
let cache = { at: 0, key: '', data: null };

const DEFAULT_DISPLAY = {
  enabled: false,
  values: ['session', 'weekly'],
  credentialsPath: '',
};

const VALID_VALUES = ['session', 'weekly', 'weekly_opus', 'weekly_sonnet'];

/** Resolve the Claude usage display settings (stored as JSON). */
export function claudeDisplayConfig() {
  const stored = getSetting('claude_display');
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === 'object') {
        return {
          enabled: parsed.enabled === true,
          values: Array.isArray(parsed.values)
            ? parsed.values.filter((v) => VALID_VALUES.includes(v))
            : DEFAULT_DISPLAY.values,
          credentialsPath: String(parsed.credentialsPath || '').trim(),
        };
      }
    } catch {
      /* fall through */
    }
  }
  return { ...DEFAULT_DISPLAY };
}

function defaultCredentialsPath() {
  return path.join(os.homedir(), '.claude', '.credentials.json');
}

/**
 * Resolve the OAuth access token: a token stored in the settings wins,
 * otherwise read Claude Code's credentials file (kept fresh by Claude Code
 * itself when it is logged in on this machine).
 */
function resolveToken(display) {
  const stored = (getSetting('claude_token') || process.env.CLAUDE_OAUTH_TOKEN || '').trim();
  if (stored) return { token: stored, source: 'settings' };

  let file = display.credentialsPath || defaultCredentialsPath();
  if (file.startsWith('~')) file = path.join(os.homedir(), file.slice(1));
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const oauth = json?.claudeAiOauth;
    if (oauth?.accessToken) {
      return {
        token: oauth.accessToken,
        source: 'file',
        expiresAt: Number(oauth.expiresAt) || null,
        subscriptionType: oauth.subscriptionType || null,
      };
    }
    return { error: `Kein OAuth-Token in ${file} gefunden.` };
  } catch {
    return { error: 'Kein Claude-Token konfiguriert.', unconfigured: true };
  }
}

/** Normalize one usage window, e.g. { utilization: 42, resets_at: "…" }. */
function parseWindow(win) {
  if (!win || typeof win !== 'object') return null;
  const utilization = Number(win.utilization);
  if (!Number.isFinite(utilization)) return null;
  return {
    percent: Math.max(0, Math.min(100, utilization)),
    resetsAt: win.resets_at || null,
  };
}

/**
 * Read the Claude subscription usage.
 * Returns { configured, session, weekly, weeklyOpus, weeklySonnet, error? }.
 */
export async function getClaudeUsage(display = claudeDisplayConfig()) {
  const resolved = resolveToken(display);
  if (!resolved.token) {
    return { configured: !resolved.unconfigured, error: resolved.error };
  }

  if (cache.data && cache.key === resolved.token && Date.now() - cache.at < CACHE_MS) {
    return cache.data;
  }

  try {
    const res = await fetch(CLAUDE_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${resolved.token}`,
        'anthropic-beta': CLAUDE_OAUTH_BETA,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      // Rate limited: keep showing the last good values.
      if (res.status === 429 && cache.data && cache.key === resolved.token) {
        return cache.data;
      }
      let error = `Claude-API: HTTP ${res.status}`;
      if (res.status === 401) {
        error =
          resolved.source === 'file'
            ? 'Claude-Token abgelaufen – Claude Code auf dem Gerät neu anmelden.'
            : 'Claude-Token ungültig oder abgelaufen.';
      } else if (res.status === 403) {
        error = 'Claude-Token hat keine Berechtigung für Nutzungsdaten.';
      }
      return { configured: true, error };
    }

    const data = await res.json();
    const result = {
      configured: true,
      session: parseWindow(data?.five_hour),
      weekly: parseWindow(data?.seven_day),
      weeklyOpus: parseWindow(data?.seven_day_opus),
      weeklySonnet: parseWindow(data?.seven_day_sonnet),
      subscriptionType: resolved.subscriptionType || null,
    };
    cache = { at: Date.now(), key: resolved.token, data: result };
    return result;
  } catch (err) {
    return {
      configured: true,
      error: err instanceof Error ? err.message : 'Claude nicht erreichbar.',
    };
  }
}
