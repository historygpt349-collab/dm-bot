import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const USERNAME_RE = /^[a-zA-Z0-9._]{1,30}$/;
const KEYWORD_RE = /^[A-Z0-9_-]{1,32}$/;
const NUMERIC_ID_RE = /^[0-9]{1,64}$/;

// Ephemeral fallback key only when ENCRYPTION_KEY env var has not been added yet
const FALLBACK_KEY_HEX = crypto.randomBytes(32).toString('hex');

export function validateInstagramUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^@+/, '');
  return USERNAME_RE.test(trimmed) ? trimmed : null;
}

export function validateTriggerKeyword(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return KEYWORD_RE.test(upper) ? upper : null;
}

export function validateNumericId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return NUMERIC_ID_RE.test(trimmed) ? trimmed : null;
}

export function validateHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 1000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizePlainText(value: unknown, maxLen = 1000): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function getDerivedAesKey(): Buffer {
  const raw = process.env['ENCRYPTION_KEY']?.trim() || FALLBACK_KEY_HEX;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptToken(plaintext: string): {
  encrypted: string;
  iv: string;
  tag: string;
} {
  const key = getDerivedAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

export function decryptToken(
  encryptedB64: string,
  ivB64: string,
  tagB64: string,
): string {
  const key = getDerivedAesKey();
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(encryptedB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
    'utf8',
  );
}

export function verifyMetaSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret || !rawBody.length) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');
  const receivedHex = signatureHeader.slice('sha256='.length).trim().toLowerCase();
  return timingSafeEqualStr(expectedHex, receivedHex);
}

export function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const addOrigin = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
          origins.add(trimmed.replace(/\/+$/, ''));
        }
      }
    }
  };

  addOrigin(process.env['APP_URL']);
  addOrigin(process.env['SHARED_APP_URL']);
  addOrigin(process.env['ALLOWED_ORIGIN']);
  origins.add('http://localhost:3000');
  origins.add('http://127.0.0.1:3000');
  return origins;
}

export function strictCorsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    next();
    return;
  }

  const allowed = getAllowedOrigins();
  const fwdHost =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
      : undefined) || req.headers.host;
  if (fwdHost) {
    allowed.add(`https://${fwdHost}`);
    allowed.add(`http://${fwdHost}`);
  }

  if (!allowed.has(originHeader)) {
    res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
    return;
  }

  res.setHeader('Access-Control-Allow-Origin', originHeader);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  res.setHeader(
    'Access-Control-Allow-Methods',
    'GET, POST, OPTIONS',
  );
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With',
  );

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  const buckets = new Map<string, RateBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    const forwarded = req.headers['x-forwarded-for'];
    const clientIp =
      (typeof forwarded === 'string'
        ? forwarded.split(',')[0]?.trim()
        : undefined) ||
      req.ip ||
      'unknown';

    const key = `${options.keyPrefix}:${clientIp}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(options.maxRequests - 1));
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait before trying again.',
        retryAfterSec: retrySec,
      });
      return;
    }

    existing.count += 1;
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader(
      'X-RateLimit-Remaining',
      String(Math.max(0, options.maxRequests - existing.count)),
    );
    next();
  };
}

export function securityHeadersMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}
