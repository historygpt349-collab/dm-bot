export type ProviderId = 'gemini' | 'groq' | 'cloudflare';
export type FollowGateMode = 'followers_only' | 'everyone';
export type DashboardTab = 'overview' | 'videos' | 'autodm' | 'ai';

export interface InstagramProfile {
  user_id: string;
  username: string;
  name?: string;
  account_type?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
}

export interface AuthStatusResponse {
  connected: boolean;
  oauthConfigured: boolean;
  redirectUri: string;
  profile: InstagramProfile | null;
}

export interface ReelItem {
  id: string;
  source: 'instagram' | 'local';
  title: string;
  handle: string;
  uploadedAt: string;
  isLatest: boolean;
  durationSec: number;
  mediaUrl?: string;
  thumbnailUrl?: string;
  permalink?: string;
  likesCount: number;
  commentsCount: number;
  hookText: string;
  caption: string;
  viralHookScore: number | null;
  willGoViral: boolean | null;
  isPerfect: boolean | null;
  verdictLabel: string;
  hookAnalysis: string;
  triggerKeyword: string;
}

export interface AutoDmRule {
  id: string;
  reelId: string;
  triggerKeyword: string;
  followGateMode: FollowGateMode;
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
}

export interface AiRoutingConfig {
  priorityOrder: ProviderId[];
  geminiModel: string;
  groqModel: string;
  cloudflareModel: string;
  autoFailover: boolean;
}

export interface ProviderStatusInfo {
  configured: boolean;
  defaultModel: string;
  models: string[];
  envVars: string[];
  tier: string;
  dailyNeuronAllowance?: number;
}

export interface AttemptTrace {
  provider: ProviderId;
  model: string;
  status: 'success' | 'skipped' | 'failed';
  latencyMs: number;
  reason?: string;
}

export const EMPTY_AUTODM_RULE: AutoDmRule = {
  id: 'rule-main',
  reelId: 'all',
  triggerKeyword: '',
  followGateMode: 'followers_only',
  followCheckPrompt: '',
  primaryMessage: '',
  variationMessage: '',
  resourceType: 'link',
  resourceLabel: '',
  resourceUrl: '',
  attachmentName: '',
  humanTypingDelaySec: 8,
  antiSpamRotation: true,
  storyMentionTrigger: false,
  commentAutoReply: true,
  active: false,
};

export const DEFAULT_AI_CONFIG: AiRoutingConfig = {
  priorityOrder: ['gemini', 'groq', 'cloudflare'],
  geminiModel: 'gemini-4-hydrogen',
  groqModel: 'llama-3.3-70b-versatile',
  cloudflareModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  autoFailover: true,
};

const STORAGE_KEYS = {
  reels: 'fxdm_user_reels_v2',
  rule: 'fxdm_user_autodm_rule_v2',
  ai: 'fxdm_ai_config_v2',
};

export function loadUserReels(): ReelItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.reels);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ReelItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveUserReels(reels: ReelItem[]): void {
  try {
    // Only persist non-blob URLs across reloads
    const clean = reels.map((r) => ({
      ...r,
      mediaUrl: r.mediaUrl?.startsWith('blob:') ? undefined : r.mediaUrl,
    }));
    localStorage.setItem(STORAGE_KEYS.reels, JSON.stringify(clean));
  } catch {
    // ignore quota errors
  }
}

export function loadAutoDmRule(): AutoDmRule {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.rule);
    if (!raw) return { ...EMPTY_AUTODM_RULE };
    return { ...EMPTY_AUTODM_RULE, ...(JSON.parse(raw) as Partial<AutoDmRule>) };
  } catch {
    return { ...EMPTY_AUTODM_RULE };
  }
}

export function saveAutoDmRule(rule: AutoDmRule): void {
  try {
    localStorage.setItem(STORAGE_KEYS.rule, JSON.stringify(rule));
  } catch {
    // ignore
  }
}

export function loadAiConfig(): AiRoutingConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.ai);
    if (!raw) return { ...DEFAULT_AI_CONFIG };
    return { ...DEFAULT_AI_CONFIG, ...(JSON.parse(raw) as Partial<AiRoutingConfig>) };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export function saveAiConfig(cfg: AiRoutingConfig): void {
  try {
    localStorage.setItem(STORAGE_KEYS.ai, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}
