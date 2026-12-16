import crypto from 'node:crypto';
import { decryptToken, encryptToken, timingSafeEqualStr } from './security.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export interface InstagramProfile {
  user_id: string;
  ig_business_id: string;
  username: string;
  name?: string;
  account_type?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
}

interface PendingStateEntry {
  stateHash: string;
  expiresAt: number;
}

interface SessionEntry {
  encryptedToken: string;
  tokenIv: string;
  tokenTag: string;
  profile?: InstagramProfile;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __oauthPendingStates?: Map<string, PendingStateEntry>;
  __oauthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__oauthPendingStates ??= new Map());
const sessions = (globalStore.__oauthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'fxdm_oauth_state';
export const SESSION_COOKIE_NAME = 'fxdm_session';

export function getAppUrl(fallbackOrigin?: string): string {
  // Prefer dynamic public HTTPS origin (supports both ais-dev and published ais-pre / custom domains)
  if (
    fallbackOrigin &&
    fallbackOrigin.startsWith('https://') &&
    !fallbackOrigin.includes('localhost') &&
    !fallbackOrigin.includes('127.0.0.1')
  ) {
    return fallbackOrigin.replace(/\/+$/, '');
  }
  const raw =
    process.env['APP_URL']?.trim() ||
    process.env['SHARED_APP_URL']?.trim() ||
    fallbackOrigin ||
    'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getRedirectUri(
  callbackPath = '/api/auth/callback',
  fallbackOrigin?: string,
): string {
  const envRedirect = process.env['REDIRECT_URI']?.trim();
  if (envRedirect) return envRedirect;
  return `${getAppUrl(fallbackOrigin)}${callbackPath}`;
}

export function getMetaOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  configId: string;
} {
  const clientId = (
    process.env['INSTAGRAM_APP_ID'] ||
    process.env['INSTAGRAM_CLIENT_ID'] ||
    ''
  ).trim();
  const clientSecret = (
    process.env['INSTAGRAM_APP_SECRET'] ||
    process.env['INSTAGRAM_CLIENT_SECRET'] ||
    ''
  ).trim();
  const configId = (process.env['META_CONFIG_ID'] || '1916446382847556').trim();
  return { clientId, clientSecret, configId };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): string {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    stateHash: sha256Hex(state),
    expiresAt: now + STATE_TTL_MS,
  });
  return state;
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieState: string | undefined,
): boolean {
  if (!incomingState || !cookieState) return false;
  if (!timingSafeEqualStr(incomingState, cookieState)) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return false;
  return timingSafeEqualStr(entry.stateHash, sha256Hex(cookieState));
}

export function saveSession(
  sessionId: string,
  accessToken: string,
  profile?: InstagramProfile,
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  const { encrypted, iv, tag } = encryptToken(accessToken);
  sessions.set(sessionId, {
    encryptedToken: encrypted,
    tokenIv: iv,
    tokenTag: tag,
    profile,
    expiresAt: now + SESSION_TTL_MS,
  });
}

export function getSession(sessionId: string | undefined): {
  accessToken: string;
  profile?: InstagramProfile;
} | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  try {
    const accessToken = decryptToken(
      entry.encryptedToken,
      entry.tokenIv,
      entry.tokenTag,
    );
    return { accessToken, profile: entry.profile };
  } catch {
    sessions.delete(sessionId);
    return null;
  }
}

export function deleteSession(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        error: errorMessage || 'Instagram authentication failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Instagram connected securely. Opening your FXDM dashboard...'
    : 'Instagram authentication failed. Please return and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>FXDM · Meta OAuth</title></head>
  <body style="background:#0e0904;color:#f5f4f7;font-family:sans-serif;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('fxdm_oauth');
            bc.postMessage(msg);
            bc.close();
          }
        } catch (e) {}
        if (window.opener) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          window.location.href = '/#dashboard';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
