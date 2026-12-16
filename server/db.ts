import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptToken, encryptToken } from './security.ts';

export interface StoredIgAccount {
  ig_business_id: string;
  username: string;
  name: string;
  followers_count: number;
  media_count: number;
  encrypted_token: string;
  token_iv: string;
  token_tag: string;
  updated_at: number;
}

export interface StoredAutoDmRule {
  id: string;
  ig_business_id: string;
  reel_id: string;
  trigger_keyword: string;
  follow_gate_mode: 'followers_only' | 'everyone';
  follow_check_prompt: string;
  primary_message: string;
  variation_message: string;
  resource_type: 'link' | 'pdf' | 'image' | 'video';
  resource_label: string;
  resource_url: string;
  attachment_name: string;
  human_typing_delay_sec: number;
  anti_spam_rotation: number;
  story_mention_trigger: number;
  comment_auto_reply: number;
  active: number;
  updated_at: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'fxdm.db');
const SCHEMA_PATH = path.resolve(process.cwd(), 'schema.sql');

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);
  dbInstance = db;
  return db;
}

export function upsertIgAccount(input: {
  igBusinessId: string;
  username: string;
  name?: string;
  followersCount?: number;
  mediaCount?: number;
  accessToken: string;
}): void {
  const db = getDb();
  const { encrypted, iv, tag } = encryptToken(input.accessToken);
  const stmt = db.prepare(`
    INSERT INTO ig_accounts (
      ig_business_id, username, name, followers_count, media_count,
      encrypted_token, token_iv, token_tag, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ig_business_id) DO UPDATE SET
      username = excluded.username,
      name = excluded.name,
      followers_count = excluded.followers_count,
      media_count = excluded.media_count,
      encrypted_token = excluded.encrypted_token,
      token_iv = excluded.token_iv,
      token_tag = excluded.token_tag,
      updated_at = excluded.updated_at
  `);
  stmt.run(
    input.igBusinessId,
    input.username,
    input.name ?? '',
    input.followersCount ?? 0,
    input.mediaCount ?? 0,
    encrypted,
    iv,
    tag,
    Date.now(),
  );
}

export function getDecryptedTokenForBusiness(
  igBusinessId: string,
): { username: string; accessToken: string } | null {
  const db = getDb();
  const stmt = db.prepare(`
    SELECT ig_business_id, username, encrypted_token, token_iv, token_tag
    FROM ig_accounts
    WHERE ig_business_id = ?
    LIMIT 1
  `);
  const row = stmt.get(igBusinessId) as StoredIgAccount | undefined;
  if (!row) return null;
  try {
    const accessToken = decryptToken(
      row.encrypted_token,
      row.token_iv,
      row.token_tag,
    );
    return { username: row.username, accessToken };
  } catch {
    return null;
  }
}

export function upsertAutoDmRule(input: {
  id: string;
  igBusinessId: string;
  reelId: string;
  triggerKeyword: string;
  followGateMode: 'followers_only' | 'everyone';
  followCheckPrompt: string;
  primaryMessage: string;
  variationMessage: string;
  resourceType: 'link' | 'pdf' | 'image' | 'video';
  resourceLabel: string;
  resourceUrl: string;
  attachmentName: string;
  humanTypingDelaySec: number;
  antiSpamRotation: boolean;
  storyMentionTrigger: boolean;
  commentAutoReply: boolean;
  active: boolean;
}): void {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO autodm_rules (
      id, ig_business_id, reel_id, trigger_keyword, follow_gate_mode,
      follow_check_prompt, primary_message, variation_message, resource_type,
      resource_label, resource_url, attachment_name, human_typing_delay_sec,
      anti_spam_rotation, story_mention_trigger, comment_auto_reply, active, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      ig_business_id = excluded.ig_business_id,
      reel_id = excluded.reel_id,
      trigger_keyword = excluded.trigger_keyword,
      follow_gate_mode = excluded.follow_gate_mode,
      follow_check_prompt = excluded.follow_check_prompt,
      primary_message = excluded.primary_message,
      variation_message = excluded.variation_message,
      resource_type = excluded.resource_type,
      resource_label = excluded.resource_label,
      resource_url = excluded.resource_url,
      attachment_name = excluded.attachment_name,
      human_typing_delay_sec = excluded.human_typing_delay_sec,
      anti_spam_rotation = excluded.anti_spam_rotation,
      story_mention_trigger = excluded.story_mention_trigger,
      comment_auto_reply = excluded.comment_auto_reply,
      active = excluded.active,
      updated_at = excluded.updated_at
  `);
  stmt.run(
    input.id,
    input.igBusinessId,
    input.reelId,
    input.triggerKeyword,
    input.followGateMode,
    input.followCheckPrompt,
    input.primaryMessage,
    input.variationMessage,
    input.resourceType,
    input.resourceLabel,
    input.resourceUrl,
    input.attachmentName,
    input.humanTypingDelaySec,
    input.antiSpamRotation ? 1 : 0,
    input.storyMentionTrigger ? 1 : 0,
    input.commentAutoReply ? 1 : 0,
    input.active ? 1 : 0,
    Date.now(),
  );
}

export function getRulesByBusinessId(igBusinessId: string): StoredAutoDmRule[] {
  const db = getDb();
  const stmt = db.prepare(`
    SELECT * FROM autodm_rules
    WHERE ig_business_id = ?
    ORDER BY updated_at DESC
    LIMIT 25
  `);
  return stmt.all(igBusinessId) as unknown as StoredAutoDmRule[];
}

export function findMatchingActiveRule(
  igBusinessId: string,
  commentText: string,
  mediaId?: string,
): StoredAutoDmRule | null {
  const db = getDb();
  const stmt = db.prepare(`
    SELECT * FROM autodm_rules
    WHERE ig_business_id = ? AND active = 1
    ORDER BY updated_at DESC
  `);
  const rules = stmt.all(igBusinessId) as unknown as StoredAutoDmRule[];
  const upperComment = commentText.toUpperCase();

  for (const r of rules) {
    if (mediaId && r.reel_id !== 'all' && r.reel_id !== mediaId) continue;
    const kw = r.trigger_keyword.trim().toUpperCase();
    if (!kw) continue;
    if (upperComment.includes(kw)) {
      return r;
    }
  }
  return null;
}

export function logDmDispatch(input: {
  igBusinessId: string;
  commentId: string;
  commenterUsername: string;
  matchedKeyword: string;
  status: string;
}): void {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO dm_dispatch_logs (
      ig_business_id, comment_id, commenter_username, matched_keyword, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    input.igBusinessId,
    input.commentId,
    input.commenterUsername,
    input.matchedKeyword,
    input.status,
    Date.now(),
  );
}
