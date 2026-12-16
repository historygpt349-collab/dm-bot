import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { GoogleGenAI } from '@google/genai';
import {
  findMatchingActiveRule,
  getDb,
  getDecryptedTokenForBusiness,
  getRulesByBusinessId,
  logDmDispatch,
  upsertAutoDmRule,
  upsertIgAccount,
} from './server/db.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSession,
  getMetaOAuthConfig,
  getRedirectUri,
  getSession,
  renderOAuthCallbackHtml,
  saveSession,
} from './server/oauthHelpers.ts';
import type { InstagramProfile } from './server/oauthHelpers.ts';
import {
  createRateLimiter,
  getAllowedOrigins,
  sanitizePlainText,
  securityHeadersMiddleware,
  strictCorsMiddleware,
  timingSafeEqualStr,
  validateHttpUrl,
  validateInstagramUsername,
  validateNumericId,
  validateTriggerKeyword,
  verifyMetaSignature,
} from './server/security.ts';

type ProviderId = 'gemini' | 'groq' | 'cloudflare';

interface AttemptTrace {
  provider: ProviderId;
  model: string;
  status: 'success' | 'skipped' | 'failed';
  latencyMs: number;
  reason?: string;
}

interface FallbackRequestOptions {
  priorityOrder?: ProviderId[];
  simulateFailProviders?: ProviderId[];
  geminiModel?: string;
  groqModel?: string;
  cloudflareModel?: string;
}

const DEFAULT_ORDER: ProviderId[] = ['gemini', 'groq', 'cloudflare'];

const DEFAULT_MODELS: Record<ProviderId, string> = {
  gemini: 'gemini-4-hydrogen',
  groq: 'llama-3.3-70b-versatile',
  cloudflare: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
};

const META_GRAPH_VERSION = 'v21.0';
const META_DIALOG_URL = 'https://www.facebook.com/dialog/oauth';
const META_TOKEN_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token`;

function getRequestOrigin(req: Request): string {
  const proto =
    (typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0]?.trim()
      : undefined) || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.includes('https')) return true;
  if (req.secure) return true;
  const appUrl = process.env['APP_URL'] || '';
  return appUrl.startsWith('https://');
}

function isOriginPermittedForMutation(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin non-fetch or server calls handled below
  const allowed = getAllowedOrigins();
  const reqOrigin = getRequestOrigin(req);
  if (reqOrigin) allowed.add(reqOrigin);
  return allowed.has(origin);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function isProviderConfigured(provider: ProviderId): boolean {
  if (provider === 'gemini') return Boolean(process.env['GEMINI_API_KEY']?.trim());
  if (provider === 'groq') return Boolean(process.env['GROQ_API_KEY']?.trim());
  if (provider === 'cloudflare') {
    return Boolean(
      process.env['CLOUDFLARE_API_TOKEN']?.trim() &&
        process.env['CLOUDFLARE_ACCOUNT_ID']?.trim(),
    );
  }
  return false;
}

async function callGeminiJson(
  prompt: string,
  systemInstruction: string,
  schema: Record<string, unknown>,
  model: string,
): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in backend environment.');
  }
  const interaction = await ai.interactions.create({
    model,
    input: prompt,
    system_instruction: systemInstruction,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  });
  const text = interaction.output_text?.trim();
  if (!text) throw new Error('Gemini returned an empty response.');
  return text;
}

async function callGroqJson(
  prompt: string,
  systemInstruction: string,
  model: string,
): Promise<string> {
  const apiKey = process.env['GROQ_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured in backend environment.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `${systemInstruction}\nReturn ONLY valid JSON matching the requested schema.`,
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Groq HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error('Groq returned empty content.');
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

async function callCloudflareJson(
  prompt: string,
  systemInstruction: string,
  model: string,
): Promise<string> {
  const token = process.env['CLOUDFLARE_API_TOKEN']?.trim();
  const accountId = process.env['CLOUDFLARE_ACCOUNT_ID']?.trim();
  if (!token || !accountId) {
    throw new Error(
      'CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is not configured.',
    );
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 18000);
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messages: [
          {
            role: 'system',
            content: `${systemInstruction}\nRespond ONLY with valid raw JSON (no markdown fences).`,
          },
          { role: 'user', content: prompt },
        ],
        max_tokens: 900,
        temperature: 0.35,
      }),
    });
    if (!res.ok) {
      throw new Error(`Cloudflare AI HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      result?: { response?: string };
      errors?: Array<{ message?: string }>;
    };
    const raw = data.result?.response?.trim();
    if (!raw) {
      throw new Error(
        data.errors?.[0]?.message || 'Cloudflare Workers AI returned empty response.',
      );
    }
    return raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  } finally {
    clearTimeout(timeout);
  }
}

async function executeWithFallback<T>(
  prompt: string,
  systemInstruction: string,
  schema: Record<string, unknown>,
  options: FallbackRequestOptions,
): Promise<{
  data: T;
  providerUsed: ProviderId;
  modelUsed: string;
  attempts: AttemptTrace[];
}> {
  const order =
    Array.isArray(options.priorityOrder) && options.priorityOrder.length > 0
      ? options.priorityOrder.filter(
          (p): p is ProviderId =>
            p === 'gemini' || p === 'groq' || p === 'cloudflare',
        )
      : DEFAULT_ORDER;

  const uniqueOrder = Array.from(new Set([...order, ...DEFAULT_ORDER]));
  const simulatedFailures = new Set(options.simulateFailProviders ?? []);
  const attempts: AttemptTrace[] = [];

  for (const provider of uniqueOrder) {
    const model =
      provider === 'gemini'
        ? options.geminiModel || DEFAULT_MODELS.gemini
        : provider === 'groq'
          ? options.groqModel || DEFAULT_MODELS.groq
          : options.cloudflareModel || DEFAULT_MODELS.cloudflare;

    if (simulatedFailures.has(provider)) {
      attempts.push({
        provider,
        model,
        status: 'failed',
        latencyMs: 14,
        reason: 'Simulated primary outage for failover verification',
      });
      continue;
    }

    if (!isProviderConfigured(provider)) {
      attempts.push({
        provider,
        model,
        status: 'skipped',
        latencyMs: 0,
        reason: `Missing backend env credential for ${provider.toUpperCase()}`,
      });
      continue;
    }

    const t0 = performance.now();
    try {
      let rawText = '';
      if (provider === 'gemini') {
        rawText = await callGeminiJson(prompt, systemInstruction, schema, model);
      } else if (provider === 'groq') {
        rawText = await callGroqJson(prompt, systemInstruction, model);
      } else {
        rawText = await callCloudflareJson(prompt, systemInstruction, model);
      }
      const parsed = JSON.parse(rawText) as T;
      const latencyMs = Math.round(performance.now() - t0);
      attempts.push({
        provider,
        model,
        status: 'success',
        latencyMs,
      });
      return { data: parsed, providerUsed: provider, modelUsed: model, attempts };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - t0);
      attempts.push({
        provider,
        model,
        status: 'failed',
        latencyMs,
        reason: err instanceof Error ? err.message : 'Provider call failed',
      });
    }
  }

  const err = new Error(
    'No configured AI provider succeeded. Check backend Secrets.',
  );
  (err as Error & { attempts?: AttemptTrace[] }).attempts = attempts;
  throw err;
}

async function resolveMetaInstagramProfile(
  accessToken: string,
): Promise<InstagramProfile | undefined> {
  // 1. Try Facebook Pages linked Instagram Business Account
  try {
    const pagesUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/me/accounts?fields=id,name,instagram_business_account{id,username,name,profile_picture_url,followers_count,media_count}`;
    const res = await fetch(pagesUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const json = (await res.json()) as {
        data?: Array<{
          id: string;
          name?: string;
          instagram_business_account?: {
            id: string;
            username?: string;
            name?: string;
            profile_picture_url?: string;
            followers_count?: number;
            media_count?: number;
          };
        }>;
      };
      for (const page of json.data ?? []) {
        const ig = page.instagram_business_account;
        if (ig?.id) {
          return {
            user_id: ig.id,
            ig_business_id: ig.id,
            username: ig.username || page.name || 'instagram_business',
            name: ig.name || page.name,
            account_type: 'BUSINESS',
            profile_picture_url: ig.profile_picture_url,
            followers_count: ig.followers_count ?? 0,
            media_count: ig.media_count ?? 0,
          };
        }
      }
    }
  } catch {
    // Fallback below
  }

  // 2. Fallback to Instagram Graph /me
  try {
    const igMeUrl = `https://graph.instagram.com/${META_GRAPH_VERSION}/me?fields=user_id,username,name,account_type,profile_picture_url,followers_count,media_count`;
    const res = await fetch(igMeUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const d = (await res.json()) as {
        user_id?: string;
        id?: string;
        username?: string;
        name?: string;
        account_type?: string;
        profile_picture_url?: string;
        followers_count?: number;
        media_count?: number;
      };
      const id = d.user_id || d.id;
      if (id) {
        return {
          user_id: id,
          ig_business_id: id,
          username: d.username || 'instagram_user',
          name: d.name,
          account_type: d.account_type || 'BUSINESS',
          profile_picture_url: d.profile_picture_url,
          followers_count: d.followers_count,
          media_count: d.media_count,
        };
      }
    }
  } catch {
    // Fallback below
  }

  // 3. Fallback to Facebook /me
  try {
    const fbMeUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/me?fields=id,name`;
    const res = await fetch(fbMeUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const d = (await res.json()) as { id?: string; name?: string };
      if (d.id) {
        return {
          user_id: d.id,
          ig_business_id: d.id,
          username: (d.name || 'meta_user').toLowerCase().replace(/[^a-z0-9._]/g, '_').slice(0, 30),
          name: d.name,
          account_type: 'META_ACCOUNT',
        };
      }
    }
  } catch {
    // Ignore
  }
  return undefined;
}

function buildMetaAuthorizeUrl(
  clientId: string,
  configId: string,
  redirectUri: string,
  state: string,
): string {
  const qs =
    `client_id=${encodeURIComponent(clientId)}` +
    `&config_id=${encodeURIComponent(configId)}` +
    `&display=popup` +
    `&override_default_response_type=true` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&state=${encodeURIComponent(state)}` +
    `&prompt=login`;
  return `${META_DIALOG_URL}?${qs}`;
}

interface MetaWebhookBody {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        id?: string;
        text?: string;
        from?: { id?: string; username?: string };
        media?: { id?: string };
      };
    }>;
  }>;
}

async function processWebhookEventAsync(payload: MetaWebhookBody): Promise<void> {
  if (payload.object !== 'instagram' || !Array.isArray(payload.entry)) return;

  for (const entry of payload.entry) {
    const igBusinessId = validateNumericId(entry.id);
    if (!igBusinessId || !Array.isArray(entry.changes)) continue;

    for (const change of entry.changes) {
      if (change.field !== 'comments' || !change.value) continue;
      const commentId = validateNumericId(change.value.id);
      const commentText = sanitizePlainText(change.value.text, 500);
      const rawUser = change.value.from?.username;
      const commenterUsername = validateInstagramUsername(rawUser) ?? 'unknown';
      const mediaId = validateNumericId(change.value.media?.id) ?? undefined;

      if (!commentId || !commentText) continue;

      const rule = findMatchingActiveRule(igBusinessId, commentText, mediaId);
      if (!rule) continue;

      const storedAuth = getDecryptedTokenForBusiness(igBusinessId);
      const accessToken =
        storedAuth?.accessToken ||
        process.env['MY_ADMIN_ACCESS_TOKEN']?.trim() ||
        '';
      if (!accessToken) {
        logDmDispatch({
          igBusinessId,
          commentId,
          commenterUsername,
          matchedKeyword: rule.trigger_keyword,
          status: 'skipped_no_token',
        });
        continue;
      }

      const replyParts = [
        rule.anti_spam_rotation && rule.variation_message && Math.random() > 0.5
          ? rule.variation_message
          : rule.primary_message,
      ];
      if (rule.resource_url) {
        replyParts.push(
          `${rule.resource_label ? `${rule.resource_label}: ` : ''}${rule.resource_url}`,
        );
      }
      const messageText = replyParts.join('\n').trim().slice(0, 1000);
      if (!messageText) continue;

      try {
        const graphUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(igBusinessId)}/messages`;
        const sendRes = await fetch(graphUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            recipient: { comment_id: commentId },
            message: { text: messageText },
          }),
        });
        logDmDispatch({
          igBusinessId,
          commentId,
          commenterUsername,
          matchedKeyword: rule.trigger_keyword,
          status: sendRes.ok ? 'sent' : `failed_${sendRes.status}`,
        });
      } catch {
        logDmDispatch({
          igBusinessId,
          commentId,
          commenterUsername,
          matchedKeyword: rule.trigger_keyword,
          status: 'network_error',
        });
      }
    }
  }
}

async function startServer() {
  // Initialize SQLite schema on boot
  getDb();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use('/api', strictCorsMiddleware);

  // Rate limiters
  const apiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 90,
    keyPrefix: 'api',
  });
  const authLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'auth',
  });
  const aiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'ai',
  });
  const webhookLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 180,
    keyPrefix: 'webhook',
  });

  // IMPORTANT: Webhook POST needs untouched raw body for HMAC-SHA256 verification BEFORE express.json()
  app.get('/api/webhook', webhookLimiter, (req: Request, res: Response) => {
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
    const token =
      typeof req.query['hub.verify_token'] === 'string'
        ? req.query['hub.verify_token']
        : '';
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';

    const expectedVerifyToken = process.env['VERIFY_TOKEN']?.trim() || '';
    if (
      mode === 'subscribe' &&
      expectedVerifyToken.length > 0 &&
      timingSafeEqualStr(token, expectedVerifyToken)
    ) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).type('text/plain').send('Verification failed');
  });

  app.post(
    '/api/webhook',
    webhookLimiter,
    express.raw({ type: 'application/json', limit: '1mb' }),
    (req: Request, res: Response) => {
      const { clientSecret } = getMetaOAuthConfig();
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const signature =
        typeof req.headers['x-hub-signature-256'] === 'string'
          ? req.headers['x-hub-signature-256']
          : undefined;

      if (!clientSecret || !verifyMetaSignature(rawBody, signature, clientSecret)) {
        res.status(401).json({ error: 'Invalid webhook signature' });
        return;
      }

      // Respond immediately with 200 OK as required by Meta
      res.status(200).type('text/plain').send('EVENT_RECEIVED');

      try {
        const parsed = JSON.parse(rawBody.toString('utf8')) as MetaWebhookBody;
        void processWebhookEventAsync(parsed);
      } catch {
        // Ignore malformed payload after 200 ack
      }
    },
  );

  // Standard JSON & cookie middlewares for all other routes
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use('/api', apiLimiter);

  // --- Meta / Instagram OAuth 2.0 Routes ---
  app.get('/api/auth/instagram', authLimiter, (req: Request, res: Response) => {
    const { clientId, configId } = getMetaOAuthConfig();
    const redirectUri = getRedirectUri('/api/auth/callback', getRequestOrigin(req));
    if (!clientId) {
      res.status(503).json({
        error: 'INSTAGRAM_APP_ID is not configured in server Secrets.',
      });
      return;
    }

    const state = createOAuthState();
    const isHttps = isHttpsRequest(req);
    res.cookie(STATE_COOKIE_NAME, state, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 10 * 60 * 1000,
    });

    const authUrl = buildMetaAuthorizeUrl(clientId, configId, redirectUri, state);
    res.redirect(302, authUrl);
  });

  app.get('/api/auth/url', authLimiter, (req: Request, res: Response) => {
    const { clientId, configId } = getMetaOAuthConfig();
    const redirectUri = getRedirectUri('/api/auth/callback', getRequestOrigin(req));
    if (!clientId) {
      res.status(400).json({
        error: 'INSTAGRAM_APP_ID is not configured in Settings > Secrets.',
        redirectUri,
      });
      return;
    }

    const state = createOAuthState();
    const isHttps = isHttpsRequest(req);
    res.cookie(STATE_COOKIE_NAME, state, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 10 * 60 * 1000,
    });

    const authUrl = buildMetaAuthorizeUrl(clientId, configId, redirectUri, state);
    res.json({ url: authUrl, redirectUri });
  });

  app.get(
    ['/api/auth/callback', '/api/auth/callback/', '/auth/callback', '/auth/callback/'],
    authLimiter,
    async (req: Request, res: Response) => {
      const error =
        typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
      const errorDesc =
        typeof req.query['error_description'] === 'string'
          ? req.query['error_description']
          : undefined;
      const code =
        typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
      const state =
        typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
      const cookieState = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

      const isHttps = isHttpsRequest(req);
      res.clearCookie(STATE_COOKIE_NAME, {
        httpOnly: true,
        secure: isHttps,
        sameSite: 'lax',
        path: '/',
      });

      if (error || !code || !consumeOAuthState(state, cookieState)) {
        res
          .status(400)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              sanitizePlainText(errorDesc || error || 'Invalid OAuth state', 200),
            ),
          );
        return;
      }

      try {
        const { clientId, clientSecret } = getMetaOAuthConfig();
        if (!clientId || !clientSecret) {
          throw new Error('Server OAuth credentials are not configured.');
        }

        const redirectUri = getRedirectUri(
          req.path.startsWith('/api/') ? '/api/auth/callback' : '/auth/callback',
          getRequestOrigin(req),
        );

        const exchangeParams = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          code,
        });

        const tokenResp = await fetch(
          `${META_TOKEN_URL}?${exchangeParams.toString()}`,
          { method: 'GET' },
        );
        const tokenData = (await tokenResp.json()) as {
          access_token?: string;
          error?: { message?: string };
        };

        if (!tokenResp.ok || !tokenData.access_token) {
          throw new Error(
            tokenData.error?.message || 'Meta authorization code exchange failed',
          );
        }

        let longLivedToken = tokenData.access_token;
        try {
          const longParams = new URLSearchParams({
            grant_type: 'fb_exchange_token',
            client_id: clientId,
            client_secret: clientSecret,
            fb_exchange_token: longLivedToken,
          });
          const longRes = await fetch(`${META_TOKEN_URL}?${longParams.toString()}`);
          if (longRes.ok) {
            const longData = (await longRes.json()) as { access_token?: string };
            if (longData.access_token) longLivedToken = longData.access_token;
          }
        } catch {
          // Keep initial token if long-lived upgrade unavailable
        }

        const profile = await resolveMetaInstagramProfile(longLivedToken);
        if (profile?.ig_business_id) {
          upsertIgAccount({
            igBusinessId: profile.ig_business_id,
            username: profile.username,
            name: profile.name,
            followersCount: profile.followers_count,
            mediaCount: profile.media_count,
            accessToken: longLivedToken,
          });
        }

        const sessionId = crypto.randomBytes(32).toString('hex');
        saveSession(sessionId, longLivedToken, profile);
        res.cookie(SESSION_COOKIE_NAME, sessionId, {
          httpOnly: true,
          secure: isHttps,
          sameSite: isHttps ? 'none' : 'lax',
          path: '/',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        res.type('html').send(renderOAuthCallbackHtml(true));
      } catch (err) {
        res
          .status(500)
          .type('html')
          .send(
            renderOAuthCallbackHtml(
              false,
              err instanceof Error ? err.message : 'Meta token exchange failed',
            ),
          );
      }
    },
  );

  app.get('/api/auth/status', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSession(sid);
    const { clientId, clientSecret } = getMetaOAuthConfig();
    const oauthConfigured = Boolean(clientId && clientSecret);

    if (session && !session.profile) {
      const freshProfile = await resolveMetaInstagramProfile(session.accessToken);
      if (freshProfile && sid) {
        saveSession(sid, session.accessToken, freshProfile);
        session.profile = freshProfile;
      }
    }

    res.json({
      connected: Boolean(session),
      oauthConfigured,
      redirectUri: getRedirectUri('/api/auth/callback', getRequestOrigin(req)),
      webhookUri: getRedirectUri('/api/webhook', getRequestOrigin(req)),
      profile: session?.profile ?? null,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    if (!isOriginPermittedForMutation(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSession(sid);
    const isHttps = isHttpsRequest(req);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: isHttps,
      sameSite: isHttps ? 'none' : 'lax',
      path: '/',
    });
    res.json({ ok: true });
  });

  // --- Parameterized AutoDM Rules Endpoints ---
  app.get('/api/rules', (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSession(sid);
    if (!session?.profile?.ig_business_id) {
      res.status(401).json({ error: 'Instagram login required.' });
      return;
    }
    const rules = getRulesByBusinessId(session.profile.ig_business_id);
    res.json({ rules });
  });

  app.post('/api/rules', (req: Request, res: Response) => {
    if (!isOriginPermittedForMutation(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSession(sid);
    if (!session?.profile?.ig_business_id) {
      res.status(401).json({ error: 'Instagram login required to save rules.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const keyword = validateTriggerKeyword(body.triggerKeyword);
    if (!keyword) {
      res.status(400).json({
        error: 'Trigger keyword must be 1–32 letters, numbers, _ or -.',
      });
      return;
    }

    const primaryMessage = sanitizePlainText(body.primaryMessage, 1000);
    if (!primaryMessage) {
      res.status(400).json({ error: 'DM message cannot be empty.' });
      return;
    }

    const resourceUrl = validateHttpUrl(body.resourceUrl ?? '');
    if (resourceUrl === null) {
      res.status(400).json({
        error: 'Resource URL must start with http:// or https://.',
      });
      return;
    }

    const ruleId =
      sanitizePlainText(body.id, 64).replace(/[^a-zA-Z0-9_-]/g, '') ||
      `rule-${session.profile.ig_business_id}`;
    const reelId =
      body.reelId === 'all'
        ? 'all'
        : validateNumericId(body.reelId) || 'all';
    const followGateMode =
      body.followGateMode === 'everyone' ? 'everyone' : 'followers_only';
    const resourceType =
      body.resourceType === 'pdf' ||
      body.resourceType === 'image' ||
      body.resourceType === 'video'
        ? body.resourceType
        : 'link';

    upsertAutoDmRule({
      id: ruleId,
      igBusinessId: session.profile.ig_business_id,
      reelId,
      triggerKeyword: keyword,
      followGateMode,
      followCheckPrompt: sanitizePlainText(body.followCheckPrompt, 400),
      primaryMessage,
      variationMessage: sanitizePlainText(body.variationMessage, 1000),
      resourceType,
      resourceLabel: sanitizePlainText(body.resourceLabel, 120),
      resourceUrl,
      attachmentName: sanitizePlainText(body.attachmentName, 120),
      humanTypingDelaySec: Math.min(
        30,
        Math.max(1, Number(body.humanTypingDelaySec) || 8),
      ),
      antiSpamRotation: Boolean(body.antiSpamRotation),
      storyMentionTrigger: Boolean(body.storyMentionTrigger),
      commentAutoReply: Boolean(body.commentAutoReply),
      active: Boolean(body.active ?? true),
    });

    res.json({ ok: true, id: ruleId });
  });

  // --- Real Instagram Graph Media & Live DM Proxy ---
  app.get('/api/instagram/media', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSession(sid);
    if (!session) {
      res.status(401).json({ error: 'Instagram account not connected.' });
      return;
    }

    const igId = session.profile?.ig_business_id;
    const fields =
      'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count';

    try {
      const primaryUrl = igId
        ? `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(igId)}/media?fields=${fields}&limit=24`
        : `https://graph.instagram.com/${META_GRAPH_VERSION}/me/media?fields=${fields}&limit=24`;

      let mediaRes = await fetch(primaryUrl, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      if (!mediaRes.ok && igId) {
        mediaRes = await fetch(
          `https://graph.instagram.com/${META_GRAPH_VERSION}/me/media?fields=${fields}&limit=24`,
          { headers: { Authorization: `Bearer ${session.accessToken}` } },
        );
      }

      const data = (await mediaRes.json()) as {
        data?: Array<Record<string, unknown>>;
        error?: { message?: string };
      };
      if (!mediaRes.ok) {
        res
          .status(400)
          .json({ error: data.error?.message || 'Failed to fetch Instagram media.' });
        return;
      }
      res.json({ media: data.data ?? [] });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Instagram media fetch error',
      });
    }
  });

  app.post('/api/instagram/send-dm', async (req: Request, res: Response) => {
    if (!isOriginPermittedForMutation(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSession(sid);
    if (!session) {
      res.status(401).json({ error: 'Connect Instagram first to send live DMs.' });
      return;
    }

    const body = req.body as {
      recipientId?: unknown;
      commentId?: unknown;
      text?: unknown;
    };
    const text = sanitizePlainText(body.text, 1000);
    if (!text) {
      res.status(400).json({ error: 'DM text is required (max 1000 chars).' });
      return;
    }

    const validCommentId = validateNumericId(body.commentId);
    const validRecipientId = validateNumericId(body.recipientId);
    const recipient = validCommentId
      ? { comment_id: validCommentId }
      : validRecipientId
        ? { id: validRecipientId }
        : null;

    if (!recipient) {
      res.status(400).json({ error: 'Provide a valid numeric commentId or recipientId.' });
      return;
    }

    try {
      const igId = session.profile?.ig_business_id;
      const endpoint = igId
        ? `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(igId)}/messages`
        : `https://graph.instagram.com/${META_GRAPH_VERSION}/me/messages`;

      const igRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          recipient,
          message: { text },
        }),
      });
      const igData = (await igRes.json()) as {
        error?: { message?: string };
        message_id?: string;
      };
      if (!igRes.ok) {
        res
          .status(400)
          .json({ error: igData.error?.message || 'Instagram DM dispatch failed.' });
        return;
      }
      res.json({ ok: true, messageId: igData.message_id });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Instagram DM API error',
      });
    }
  });

  // --- Multi-Model AI Backend Routes ---
  app.get('/api/ai/status', (_req: Request, res: Response) => {
    res.json({
      providers: {
        gemini: {
          configured: isProviderConfigured('gemini'),
          defaultModel: DEFAULT_MODELS.gemini,
          models: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
          envVars: ['GEMINI_API_KEY'],
          tier: 'Google AI Studio · Interactions API',
        },
        groq: {
          configured: isProviderConfigured('groq'),
          defaultModel: DEFAULT_MODELS.groq,
          models: [
            'llama-3.3-70b-versatile',
            'llama-3.1-8b-instant',
            'mixtral-8x7b-32768',
          ],
          envVars: ['GROQ_API_KEY'],
          tier: 'Groq LPU Ultra-Low Latency',
        },
        cloudflare: {
          configured: isProviderConfigured('cloudflare'),
          defaultModel: DEFAULT_MODELS.cloudflare,
          models: [
            '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            '@cf/meta/llama-3.1-8b-instruct-fast',
            '@cf/qwen/qwen2.5-coder-32b-instruct',
          ],
          envVars: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
          tier: 'Cloudflare Workers AI · 10,000+ Free Neurons/Day',
          dailyNeuronAllowance: 10000,
        },
      },
    });
  });

  app.post('/api/ai/analyze-reel', aiLimiter, async (req: Request, res: Response) => {
    const body = req.body as {
      title?: unknown;
      caption?: unknown;
      hookText?: unknown;
      durationSec?: unknown;
      priorityOrder?: ProviderId[];
      geminiModel?: string;
      groqModel?: string;
      cloudflareModel?: string;
    };

    const title = sanitizePlainText(body.title, 180);
    const hookText = sanitizePlainText(body.hookText, 300);
    const caption = sanitizePlainText(body.caption, 1200);
    const durationSec = Math.min(300, Math.max(1, Number(body.durationSec) || 28));

    if (!title && !hookText && !caption) {
      res
        .status(400)
        .json({ error: 'Provide at least a Reel title, hook line, or caption.' });
      return;
    }

    const schema = {
      type: 'object',
      properties: {
        viralHookScore: { type: 'integer' },
        willGoViral: { type: 'boolean' },
        isPerfect: { type: 'boolean' },
        verdictLabel: { type: 'string' },
        hookStrength: { type: 'string' },
        retentionRisk: { type: 'string' },
        recommendedKeyword: { type: 'string' },
        improvementTip: { type: 'string' },
      },
      required: [
        'viralHookScore',
        'willGoViral',
        'isPerfect',
        'verdictLabel',
        'hookStrength',
        'retentionRisk',
        'recommendedKeyword',
        'improvementTip',
      ],
    };

    const prompt = `Analyze this Instagram Reel for FX Institute (FXDM AutoDM):
Title: ${title || 'Untitled Reel'}
Opening 3-Second Hook: ${hookText || 'N/A'}
Caption: ${caption || 'N/A'}
Duration: ${durationSec}s

Evaluate:
1. viralHookScore (0-100)
2. willGoViral (boolean: true if score >= 75)
3. isPerfect (boolean: true if hook, pacing, and comment-DM CTA are all tightly aligned)
4. verdictLabel (concise 2-4 word verdict)
5. hookStrength (1 concise sentence analyzing the first 3 seconds)
6. retentionRisk (1 concise sentence identifying drop-off risk)
7. recommendedKeyword (1 uppercase trigger keyword for comment AutoDM)
8. improvementTip (1 actionable edit to boost shares & comments)`;

    try {
      const result = await executeWithFallback(
        prompt,
        'You are the FX Institute viral Instagram Reels & AutoDM strategist. Return crisp, honest, actionable JSON.',
        schema,
        {
          priorityOrder: body.priorityOrder,
          geminiModel: body.geminiModel,
          groqModel: body.groqModel,
          cloudflareModel: body.cloudflareModel,
        },
      );
      res.json(result);
    } catch (err) {
      const e = err as Error & { attempts?: AttemptTrace[] };
      res.status(503).json({
        error: e.message,
        attempts: e.attempts ?? [],
      });
    }
  });

  app.post('/api/ai/humanize-dm', aiLimiter, async (req: Request, res: Response) => {
    const body = req.body as {
      draftMessage?: unknown;
      resourceLink?: unknown;
      resourceUrl?: unknown;
      resourceLabel?: unknown;
      followGateMode?: 'followers_only' | 'everyone';
      triggerKeyword?: unknown;
      tone?: unknown;
      priorityOrder?: ProviderId[];
      geminiModel?: string;
      groqModel?: string;
      cloudflareModel?: string;
    };

    const draft = sanitizePlainText(body.draftMessage, 1000);
    if (!draft) {
      res.status(400).json({ error: 'Provide a draft message to humanize.' });
      return;
    }

    const safeLink =
      validateHttpUrl(body.resourceUrl ?? body.resourceLink ?? '') ?? '';
    const safeKeyword = validateTriggerKeyword(body.triggerKeyword) ?? 'FX';
    const safeLabel = sanitizePlainText(body.resourceLabel, 120) || 'Resource';
    const safeTone =
      sanitizePlainText(body.tone, 100) || 'Warm, crisp creator voice';

    const schema = {
      type: 'object',
      properties: {
        primaryDm: { type: 'string' },
        followCheckPrompt: { type: 'string' },
        variations: { type: 'array', items: { type: 'string' } },
        humanScore: { type: 'integer' },
      },
      required: ['primaryDm', 'followCheckPrompt', 'variations', 'humanScore'],
    };

    const prompt = `Rewrite this Instagram AutoDM so it reads 100% like a real human creator texting a follower—warm, conversational, zero robotic marketing fluff, avoiding spam triggers.
Draft: ${draft}
Trigger Keyword: ${safeKeyword}
Resource Label: ${safeLabel}
Resource Link: ${safeLink}
Follow Mode: ${body.followGateMode === 'followers_only' ? 'Require Follow before unlocking resource' : 'Send to everyone immediately'}
Tone: ${safeTone}

Return JSON with:
- primaryDm: natural main reply
- followCheckPrompt: natural friendly check asking them to follow first if follow gate is active
- variations: 2 alternate natural phrasings so Instagram anti-spam rotation stays safe
- humanScore: integer 0-100 rating naturalness`;

    try {
      const result = await executeWithFallback(
        prompt,
        'You craft natural, high-converting human-toned Instagram DMs for FX Institute (FXDM). Never sound automated or spammy.',
        schema,
        {
          priorityOrder: body.priorityOrder,
          geminiModel: body.geminiModel,
          groqModel: body.groqModel,
          cloudflareModel: body.cloudflareModel,
        },
      );
      res.json(result);
    } catch (err) {
      const e = err as Error & { attempts?: AttemptTrace[] };
      res.status(503).json({
        error: e.message,
        attempts: e.attempts ?? [],
      });
    }
  });

  app.post('/api/ai/test-fallback', aiLimiter, async (req: Request, res: Response) => {
    const body = req.body as FallbackRequestOptions;
    const schema = {
      type: 'object',
      properties: {
        status: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['status', 'note'],
    };

    try {
      const result = await executeWithFallback(
        'Confirm multi-model AutoDM routing readiness in one short sentence.',
        'Return compact JSON confirming backend routing status.',
        schema,
        {
          priorityOrder: body.priorityOrder,
          simulateFailProviders: body.simulateFailProviders,
          geminiModel: body.geminiModel,
          groqModel: body.groqModel,
          cloudflareModel: body.cloudflareModel,
        },
      );
      res.json(result);
    } catch (err) {
      const e = err as Error & { attempts?: AttemptTrace[] };
      res.status(503).json({
        error: e.message,
        attempts: e.attempts ?? [],
      });
    }
  });

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const port = Number(process.env['PORT']) || 3000;

  if (process.env['NODE_ENV'] === 'production') {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`FXDM server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : 'Boot error');
  process.exit(1);
});
