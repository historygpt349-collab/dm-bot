/// <reference lib="webworker" />

interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface D1Binding {
  prepare(query: string): D1Prepared;
}

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  DB?: D1Binding;
  APP_URL?: string;
  ALLOWED_ORIGIN?: string;
  REDIRECT_URI?: string;
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  META_CONFIG_ID?: string;
  VERIFY_TOKEN?: string;
  MY_ADMIN_ACCESS_TOKEN?: string;
  ENCRYPTION_KEY?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
}

interface WorkerCtx {
  waitUntil(promise: Promise<unknown>): void;
}

const META_GRAPH_VERSION = 'v21.0';
const META_DIALOG_URL = 'https://www.facebook.com/dialog/oauth';
const META_TOKEN_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token`;
const STATE_COOKIE_NAME = 'fxdm_oauth_state';
const SESSION_COOKIE_NAME = 'fxdm_session';

const USERNAME_RE = /^[a-zA-Z0-9._]{1,30}$/;
const KEYWORD_RE = /^[A-Z0-9_-]{1,32}$/;
const NUMERIC_ID_RE = /^[0-9]{1,64}$/;

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string, keyPrefix: string, maxRequests: number): boolean {
  const now = Date.now();
  const key = `${keyPrefix}:${ip}`;
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

function getCorsOrigin(request: Request, env: WorkerEnv): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const allowed = new Set<string>();
  for (const raw of [env.APP_URL, env.ALLOWED_ORIGIN, request.url]) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const t = part.trim();
      if (!t) continue;
      try {
        allowed.add(new URL(t).origin);
      } catch {
        // ignore invalid origin
      }
    }
  }
  return allowed.has(origin) ? origin : 'DENY';
}

function withCorsHeaders(
  headers: Headers,
  corsOrigin: string | null,
): Headers {
  if (corsOrigin && corsOrigin !== 'DENY') {
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  corsOrigin: string | null,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = withCorsHeaders(
    new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }),
    corsOrigin,
  );
  return new Response(JSON.stringify(body), { status, headers });
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function toBase64(bytes: Uint8Array): string {
  let str = '';
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function importAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(secret),
  );
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

async function encryptAesGcm(
  plaintext: string,
  secret: string,
): Promise<{ encrypted: string; iv: string; tag: string }> {
  const key = await importAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const encoded = new TextEncoder().encode(plaintext);
  const buf = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded),
  );
  const tagStart = buf.length - 16;
  return {
    encrypted: toBase64(buf.subarray(0, tagStart)),
    iv: toBase64(iv),
    tag: toBase64(buf.subarray(tagStart)),
  };
}

async function decryptAesGcm(
  encryptedB64: string,
  ivB64: string,
  tagB64: string,
  secret: string,
): Promise<string> {
  const key = await importAesKey(secret);
  const iv = fromBase64(ivB64);
  const enc = fromBase64(encryptedB64);
  const tag = fromBase64(tagB64);
  const combined = new Uint8Array(new ArrayBuffer(enc.length + tag.length));
  combined.set(enc, 0);
  combined.set(tag, enc.length);
  const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);
  return new TextDecoder().decode(dec);
}

async function verifyMetaSignature(
  rawBody: ArrayBuffer,
  headerSig: string | null,
  appSecret: string,
): Promise<boolean> {
  if (!headerSig || !headerSig.startsWith('sha256=') || !appSecret) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = new Uint8Array(await crypto.subtle.sign('HMAC', key, rawBody));
  const expectedHex = Array.from(sigBuf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const incomingHex = headerSig.slice('sha256='.length).trim().toLowerCase();
  return timingSafeEqualStr(expectedHex, incomingHex);
}

function sanitizeText(value: unknown, maxLen = 1000): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function randomHex(byteCount = 32): string {
  const arr = crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getWorkerRedirectUri(request: Request, env: WorkerEnv): string {
  if (env.REDIRECT_URI?.trim()) return env.REDIRECT_URI.trim();
  const base = (env.APP_URL?.trim() || new URL(request.url).origin).replace(
    /\/+$/,
    '',
  );
  return `${base}/api/auth/callback`;
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerCtx,
  ): Promise<Response> {
    const url = new URL(request.url);
    const corsOrigin = url.pathname.startsWith('/api/')
      ? getCorsOrigin(request, env)
      : null;

    if (corsOrigin === 'DENY') {
      return new Response(JSON.stringify({ error: 'CORS origin denied' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, {
        status: 204,
        headers: withCorsHeaders(new Headers(), corsOrigin),
      });
    }

    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (url.pathname.startsWith('/api/')) {
      const limit = url.pathname.startsWith('/api/webhook') ? 180 : 90;
      if (!checkRateLimit(clientIp, url.pathname.split('/')[2] || 'api', limit)) {
        return jsonResponse(
          { error: 'Rate limit exceeded. Please try again shortly.' },
          429,
          corsOrigin,
        );
      }
    }

    // 1. Webhook GET verification
    if (url.pathname === '/api/webhook' && request.method === 'GET') {
      const mode = url.searchParams.get('hub.mode') || '';
      const token = url.searchParams.get('hub.verify_token') || '';
      const challenge = url.searchParams.get('hub.challenge') || '';
      const expected = env.VERIFY_TOKEN?.trim() || '';
      if (mode === 'subscribe' && expected && timingSafeEqualStr(token, expected)) {
        return new Response(challenge, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
      return new Response('Forbidden', { status: 403 });
    }

    // 2. Webhook POST with HMAC-SHA256 verification
    if (url.pathname === '/api/webhook' && request.method === 'POST') {
      const rawBody = await request.arrayBuffer();
      const sig = request.headers.get('x-hub-signature-256');
      const secret = env.INSTAGRAM_APP_SECRET?.trim() || '';
      const valid = await verifyMetaSignature(rawBody, sig, secret);
      if (!valid) {
        return jsonResponse({ error: 'Invalid webhook signature' }, 401, corsOrigin);
      }

      ctx.waitUntil(
        (async () => {
          try {
            const payload = JSON.parse(new TextDecoder().decode(rawBody)) as {
              object?: string;
              entry?: Array<{
                id?: string;
                changes?: Array<{
                  field?: string;
                  value?: {
                    id?: string;
                    text?: string;
                    from?: { username?: string };
                    media?: { id?: string };
                  };
                }>;
              }>;
            };
            if (payload.object !== 'instagram' || !payload.entry || !env.DB) return;

            for (const entry of payload.entry) {
              if (!entry.id || !NUMERIC_ID_RE.test(entry.id) || !entry.changes) continue;
              const igBusinessId = entry.id;
              for (const ch of entry.changes) {
                if (ch.field !== 'comments' || !ch.value?.id || !ch.value?.text) continue;
                const commentId = ch.value.id;
                if (!NUMERIC_ID_RE.test(commentId)) continue;
                const commentText = sanitizeText(ch.value.text, 500);
                const commenter = USERNAME_RE.test(ch.value.from?.username || '')
                  ? ch.value.from!.username!
                  : 'unknown';

                const rulesRes = await env.DB.prepare(
                  'SELECT * FROM autodm_rules WHERE ig_business_id = ? AND active = 1 ORDER BY updated_at DESC',
                )
                  .bind(igBusinessId)
                  .all<{
                    trigger_keyword: string;
                    primary_message: string;
                    variation_message: string;
                    resource_label: string;
                    resource_url: string;
                    anti_spam_rotation: number;
                  }>();

                const upper = commentText.toUpperCase();
                const matched = rulesRes.results.find(
                  (r) =>
                    r.trigger_keyword &&
                    upper.includes(r.trigger_keyword.toUpperCase()),
                );
                if (!matched) continue;

                const acct = await env.DB.prepare(
                  'SELECT encrypted_token, token_iv, token_tag FROM ig_accounts WHERE ig_business_id = ? LIMIT 1',
                )
                  .bind(igBusinessId)
                  .first<{
                    encrypted_token: string;
                    token_iv: string;
                    token_tag: string;
                  }>();

                let token = env.MY_ADMIN_ACCESS_TOKEN?.trim() || '';
                if (acct && env.ENCRYPTION_KEY?.trim()) {
                  try {
                    token = await decryptAesGcm(
                      acct.encrypted_token,
                      acct.token_iv,
                      acct.token_tag,
                      env.ENCRYPTION_KEY.trim(),
                    );
                  } catch {
                    // keep fallback
                  }
                }
                if (!token) continue;

                const bodyText = [
                  matched.primary_message,
                  matched.resource_url
                    ? `${matched.resource_label ? `${matched.resource_label}: ` : ''}${matched.resource_url}`
                    : '',
                ]
                  .filter(Boolean)
                  .join('\n');

                const sendRes = await fetch(
                  `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(igBusinessId)}/messages`,
                  {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                      recipient: { comment_id: commentId },
                      message: { text: bodyText },
                    }),
                  },
                );

                await env.DB.prepare(
                  'INSERT INTO dm_dispatch_logs (ig_business_id, comment_id, commenter_username, matched_keyword, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                )
                  .bind(
                    igBusinessId,
                    commentId,
                    commenter,
                    matched.trigger_keyword,
                    sendRes.ok ? 'sent' : `failed_${sendRes.status}`,
                    Date.now(),
                  )
                  .run();
              }
            }
          } catch {
            // background worker error ignored after 200 ack
          }
        })(),
      );

      return new Response('EVENT_RECEIVED', { status: 200 });
    }

    // 3. Meta OAuth Redirect (/api/auth/instagram & /api/auth/url)
    if (
      (url.pathname === '/api/auth/instagram' || url.pathname === '/api/auth/url') &&
      request.method === 'GET'
    ) {
      const clientId = env.INSTAGRAM_APP_ID?.trim() || '';
      const configId = env.META_CONFIG_ID?.trim() || '1916446382847556';
      const redirectUri = getWorkerRedirectUri(request, env);
      if (!clientId) {
        return jsonResponse(
          { error: 'INSTAGRAM_APP_ID not configured in Worker secrets' },
          503,
          corsOrigin,
        );
      }

      const state = randomHex(32);
      const authUrl =
        `${META_DIALOG_URL}?client_id=${encodeURIComponent(clientId)}` +
        `&config_id=${encodeURIComponent(configId)}` +
        `&display=popup&override_default_response_type=true` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&response_type=code&state=${encodeURIComponent(state)}&prompt=login`;

      const cookieHeader = `${STATE_COOKIE_NAME}=${encodeURIComponent(state)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`;

      if (url.pathname === '/api/auth/url') {
        return jsonResponse({ url: authUrl, redirectUri }, 200, corsOrigin, {
          'Set-Cookie': cookieHeader,
        });
      }

      return new Response(null, {
        status: 302,
        headers: {
          Location: authUrl,
          'Set-Cookie': cookieHeader,
        },
      });
    }

    // 4. Meta OAuth Callback (/api/auth/callback)
    if (url.pathname === '/api/auth/callback' && request.method === 'GET') {
      const code = url.searchParams.get('code') || '';
      const state = url.searchParams.get('state') || '';
      const cookies = parseCookies(request.headers.get('Cookie'));
      const cookieState = cookies[STATE_COOKIE_NAME] || '';

      if (!code || !state || !cookieState || !timingSafeEqualStr(state, cookieState)) {
        return new Response('Invalid OAuth state', { status: 400 });
      }

      const clientId = env.INSTAGRAM_APP_ID?.trim() || '';
      const clientSecret = env.INSTAGRAM_APP_SECRET?.trim() || '';
      const encKey = env.ENCRYPTION_KEY?.trim() || '';
      const redirectUri = getWorkerRedirectUri(request, env);

      const tokenUrl =
        `${META_TOKEN_URL}?client_id=${encodeURIComponent(clientId)}` +
        `&client_secret=${encodeURIComponent(clientSecret)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&code=${encodeURIComponent(code)}`;

      const tokenRes = await fetch(tokenUrl);
      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenRes.ok || !tokenJson.access_token) {
        return new Response('Meta OAuth token exchange failed', { status: 500 });
      }

      let accessToken = tokenJson.access_token;
      const longUrl =
        `${META_TOKEN_URL}?grant_type=fb_exchange_token` +
        `&client_id=${encodeURIComponent(clientId)}` +
        `&client_secret=${encodeURIComponent(clientSecret)}` +
        `&fb_exchange_token=${encodeURIComponent(accessToken)}`;
      const longRes = await fetch(longUrl);
      if (longRes.ok) {
        const longJson = (await longRes.json()) as { access_token?: string };
        if (longJson.access_token) accessToken = longJson.access_token;
      }

      const acctRes = await fetch(
        `https://graph.facebook.com/${META_GRAPH_VERSION}/me/accounts?fields=id,name,instagram_business_account{id,username,name,followers_count,media_count}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      let igId = '';
      let igUsername = 'instagram_user';
      let igName = '';
      let followers = 0;
      let mediaCount = 0;

      if (acctRes.ok) {
        const acctData = (await acctRes.json()) as {
          data?: Array<{
            instagram_business_account?: {
              id: string;
              username?: string;
              name?: string;
              followers_count?: number;
              media_count?: number;
            };
          }>;
        };
        const ig = acctData.data?.find((d) => d.instagram_business_account)
          ?.instagram_business_account;
        if (ig) {
          igId = ig.id;
          igUsername = ig.username || igUsername;
          igName = ig.name || '';
          followers = ig.followers_count || 0;
          mediaCount = ig.media_count || 0;
        }
      }

      if (env.DB && igId && encKey) {
        const { encrypted, iv, tag } = await encryptAesGcm(accessToken, encKey);
        await env.DB.prepare(
          `INSERT INTO ig_accounts (ig_business_id, username, name, followers_count, media_count, encrypted_token, token_iv, token_tag, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(ig_business_id) DO UPDATE SET
             username = excluded.username, name = excluded.name,
             followers_count = excluded.followers_count, media_count = excluded.media_count,
             encrypted_token = excluded.encrypted_token, token_iv = excluded.token_iv,
             token_tag = excluded.token_tag, updated_at = excluded.updated_at`,
        )
          .bind(
            igId,
            igUsername,
            igName,
            followers,
            mediaCount,
            encrypted,
            iv,
            tag,
            Date.now(),
          )
          .run();
      }

      // Store encrypted session payload inside HttpOnly Secure cookie
      const sessionPayload = JSON.stringify({
        ig_business_id: igId,
        username: igUsername,
        followers_count: followers,
        media_count: mediaCount,
        token: accessToken,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      });
      const sealed = encKey
        ? await encryptAesGcm(sessionPayload, encKey)
        : { encrypted: '', iv: '', tag: '' };

      const sessionCookie = encKey
        ? `${SESSION_COOKIE_NAME}=${encodeURIComponent(JSON.stringify(sealed))}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=604800`
        : '';

      const html = `<!doctype html><html><body style="background:#0e0904;color:#f5f4f7;font-family:sans-serif;padding:24px"><script>if(window.opener){window.opener.postMessage({type:'OAUTH_AUTH_SUCCESS'},window.location.origin);window.close();}else{window.location.href='/#dashboard';}</script><p>Connected securely.</p></body></html>`;
      const headers = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': `${STATE_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
      });
      if (sessionCookie) headers.append('Set-Cookie', sessionCookie);

      return new Response(html, { status: 200, headers });
    }

    // 5. Auth Status & Rules API in Worker
    if (url.pathname === '/api/auth/status' && request.method === 'GET') {
      const cookies = parseCookies(request.headers.get('Cookie'));
      let profile: Record<string, unknown> | null = null;
      if (cookies[SESSION_COOKIE_NAME] && env.ENCRYPTION_KEY?.trim()) {
        try {
          const sealed = JSON.parse(cookies[SESSION_COOKIE_NAME]) as {
            encrypted: string;
            iv: string;
            tag: string;
          };
          const plain = await decryptAesGcm(
            sealed.encrypted,
            sealed.iv,
            sealed.tag,
            env.ENCRYPTION_KEY.trim(),
          );
          const sess = JSON.parse(plain) as {
            ig_business_id: string;
            username: string;
            followers_count?: number;
            media_count?: number;
            exp: number;
          };
          if (sess.exp > Date.now()) {
            profile = {
              user_id: sess.ig_business_id,
              ig_business_id: sess.ig_business_id,
              username: sess.username,
              followers_count: sess.followers_count,
              media_count: sess.media_count,
            };
          }
        } catch {
          profile = null;
        }
      }

      return jsonResponse(
        {
          connected: Boolean(profile),
          oauthConfigured: Boolean(env.INSTAGRAM_APP_ID?.trim() && env.INSTAGRAM_APP_SECRET?.trim()),
          redirectUri: getWorkerRedirectUri(request, env),
          profile,
        },
        200,
        corsOrigin,
      );
    }

    if (url.pathname === '/api/rules' && request.method === 'POST' && env.DB) {
      const body = (await request.json()) as Record<string, unknown>;
      const kw = String(body.triggerKeyword || '').trim().toUpperCase();
      if (!KEYWORD_RE.test(kw)) {
        return jsonResponse({ error: 'Invalid keyword format' }, 400, corsOrigin);
      }
      const primaryMessage = sanitizeText(body.primaryMessage, 1000);
      if (!primaryMessage) {
        return jsonResponse({ error: 'Message required' }, 400, corsOrigin);
      }
      const cookies = parseCookies(request.headers.get('Cookie'));
      if (!cookies[SESSION_COOKIE_NAME] || !env.ENCRYPTION_KEY?.trim()) {
        return jsonResponse({ error: 'Login required' }, 401, corsOrigin);
      }
      const sealed = JSON.parse(cookies[SESSION_COOKIE_NAME]) as {
        encrypted: string;
        iv: string;
        tag: string;
      };
      const sess = JSON.parse(
        await decryptAesGcm(
          sealed.encrypted,
          sealed.iv,
          sealed.tag,
          env.ENCRYPTION_KEY.trim(),
        ),
      ) as { ig_business_id: string };

      const id = `rule-${sess.ig_business_id}`;
      await env.DB.prepare(
        `INSERT INTO autodm_rules (id, ig_business_id, reel_id, trigger_keyword, follow_gate_mode, follow_check_prompt, primary_message, variation_message, resource_type, resource_label, resource_url, attachment_name, human_typing_delay_sec, anti_spam_rotation, story_mention_trigger, comment_auto_reply, active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET trigger_keyword=excluded.trigger_keyword, primary_message=excluded.primary_message, resource_url=excluded.resource_url, updated_at=excluded.updated_at`,
      )
        .bind(
          id,
          sess.ig_business_id,
          'all',
          kw,
          body.followGateMode === 'everyone' ? 'everyone' : 'followers_only',
          sanitizeText(body.followCheckPrompt, 400),
          primaryMessage,
          sanitizeText(body.variationMessage, 1000),
          'link',
          sanitizeText(body.resourceLabel, 120),
          sanitizeText(body.resourceUrl, 1000),
          sanitizeText(body.attachmentName, 120),
          Math.min(30, Math.max(1, Number(body.humanTypingDelaySec) || 8)),
          body.antiSpamRotation ? 1 : 0,
          body.storyMentionTrigger ? 1 : 0,
          body.commentAutoReply ? 1 : 0,
          1,
          Date.now(),
        )
        .run();

      return jsonResponse({ ok: true, id }, 200, corsOrigin);
    }

    // Serve built static frontend assets from ./dist
    return env.ASSETS.fetch(request);
  },
};
