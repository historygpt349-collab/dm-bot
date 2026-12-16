import {
  loadAiConfig,
  loadAutoDmRule,
  loadUserReels,
  saveAiConfig,
  saveAutoDmRule,
  saveUserReels,
} from './data.ts';
import type {
  AiRoutingConfig,
  AttemptTrace,
  AuthStatusResponse,
  AutoDmRule,
  DashboardTab,
  FollowGateMode,
  ProviderId,
  ProviderStatusInfo,
  ReelItem,
} from './data.ts';
import type { InstagramAuthClient } from './instagramAuth.ts';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PROVIDER_LABELS: Record<ProviderId, string> = {
  gemini: 'Google Gemini',
  groq: 'Groq LPU',
  cloudflare: 'Cloudflare Workers AI',
};

export class FxdmDashboard {
  private root: HTMLElement;
  private auth: InstagramAuthClient;
  private activeTab: DashboardTab = 'overview';

  private authStatus: AuthStatusResponse;
  private igReels: ReelItem[] = [];
  private localReels: ReelItem[] = loadUserReels();
  private selectedReelId = '';

  private rule: AutoDmRule = loadAutoDmRule();
  private aiConfig: AiRoutingConfig = loadAiConfig();

  private providerStatus: Record<ProviderId, ProviderStatusInfo> | null = null;
  private statusError = '';
  private mediaBusy = false;
  private mediaNotice = '';

  // Interactive states
  private previewAsFollower = false;
  private saveFlash = '';
  private dispatchRecipient = '';
  private dispatchStatus = '';
  private dispatchBusy = false;

  // Reel analyzer & upload state
  private analyzerTitle = '';
  private analyzerHook = '';
  private analyzerCaption = '';
  private analyzerDuration = 28;
  private uploadedVideoUrl = '';
  private analyzerBusy = false;
  private analyzerError = '';
  private analyzerResult: {
    viralHookScore: number;
    willGoViral: boolean;
    isPerfect: boolean;
    verdictLabel: string;
    hookStrength: string;
    retentionRisk: string;
    recommendedKeyword: string;
    improvementTip: string;
    providerUsed: ProviderId;
    modelUsed: string;
  } | null = null;

  // DM humanizer state
  private dmTone = 'Warm, casual creator voice';
  private humanizeBusy = false;
  private humanizeNotice = '';

  // Fallback tester state
  private simulatePrimaryFailure = false;
  private testBusy = false;
  private testError = '';
  private testTrace: AttemptTrace[] = [];
  private testSuccessSummary = '';

  constructor(root: HTMLElement, auth: InstagramAuthClient) {
    this.root = root;
    this.auth = auth;
    this.authStatus = auth.getStatus();

    this.auth.onChange((st) => {
      const becameConnected = !this.authStatus.connected && st.connected;
      this.authStatus = st;
      if (becameConnected) {
        void this.fetchInstagramMedia();
        void this.fetchSavedRules();
      } else if (!st.connected) {
        this.igReels = [];
      }
      this.render();
    });

    this.render();
    void this.fetchAiStatus();
  }

  private getAllReels(): ReelItem[] {
    return [...this.igReels, ...this.localReels];
  }

  private getSelectedReel(): ReelItem | null {
    const all = this.getAllReels();
    if (all.length === 0) return null;
    return all.find((r) => r.id === this.selectedReelId) ?? all[0];
  }

  setTab(tab: DashboardTab): void {
    this.activeTab = tab;
    this.render();
    if (tab === 'ai' && !this.providerStatus) {
      void this.fetchAiStatus();
    }
  }

  async fetchInstagramMedia(): Promise<void> {
    if (!this.authStatus.connected) return;
    this.mediaBusy = true;
    this.mediaNotice = '';
    this.render();
    try {
      const res = await fetch('/api/instagram/media', { credentials: 'include' });
      const data = (await res.json()) as {
        error?: string;
        media?: Array<{
          id: string;
          caption?: string;
          media_type?: string;
          media_product_type?: string;
          media_url?: string;
          thumbnail_url?: string;
          permalink?: string;
          timestamp?: string;
          like_count?: number;
          comments_count?: number;
        }>;
      };
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const handle = this.authStatus.profile?.username
        ? `@${this.authStatus.profile.username}`
        : '@instagram';
      const items = (data.media ?? []).map((m, idx): ReelItem => {
        const cap = m.caption || '';
        const firstLine = cap.split('\n')[0]?.trim() || `${m.media_product_type || m.media_type || 'Media'} #${idx + 1}`;
        const ts = m.timestamp ? new Date(m.timestamp).toLocaleString() : 'Live IG Upload';
        return {
          id: m.id,
          source: 'instagram',
          title: firstLine.slice(0, 64),
          handle,
          uploadedAt: ts,
          isLatest: idx === 0,
          durationSec: 30,
          mediaUrl: m.media_url,
          thumbnailUrl: m.thumbnail_url,
          permalink: m.permalink,
          likesCount: m.like_count ?? 0,
          commentsCount: m.comments_count ?? 0,
          hookText: firstLine,
          caption: cap,
          viralHookScore: null,
          willGoViral: null,
          isPerfect: null,
          verdictLabel: 'Ready for AI Audit',
          hookAnalysis: 'Click "Analyze Selected with AI" to score this Reel.',
          triggerKeyword: '',
        };
      });
      this.igReels = items;
      if (items[0] && !this.selectedReelId) {
        this.selectedReelId = items[0].id;
      }
      this.mediaNotice =
        items.length > 0
          ? `Synced ${items.length} real Instagram posts/Reels from ${handle}.`
          : 'Connected! No media posts returned on this Instagram account yet.';
    } catch (err) {
      this.mediaNotice =
        err instanceof Error ? err.message : 'Could not fetch Instagram media.';
    } finally {
      this.mediaBusy = false;
      this.render();
    }
  }

  private async fetchSavedRules(): Promise<void> {
    if (!this.authStatus.connected) return;
    try {
      const res = await fetch('/api/rules', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        rules?: Array<{
          id: string;
          reel_id: string;
          trigger_keyword: string;
          follow_gate_mode: FollowGateMode;
          follow_check_prompt: string;
          primary_message: string;
          variation_message: string;
          resource_type: AutoDmRule['resourceType'];
          resource_label: string;
          resource_url: string;
          attachment_name: string;
          human_typing_delay_sec: number;
          anti_spam_rotation: number;
          story_mention_trigger: number;
          comment_auto_reply: number;
          active: number;
        }>;
      };
      const first = data.rules?.[0];
      if (!first) return;
      this.rule = {
        id: first.id,
        reelId: first.reel_id,
        triggerKeyword: first.trigger_keyword,
        followGateMode: first.follow_gate_mode,
        followCheckPrompt: first.follow_check_prompt,
        primaryMessage: first.primary_message,
        variationMessage: first.variation_message,
        resourceType: first.resource_type,
        resourceLabel: first.resource_label,
        resourceUrl: first.resource_url,
        attachmentName: first.attachment_name,
        humanTypingDelaySec: first.human_typing_delay_sec,
        antiSpamRotation: Boolean(first.anti_spam_rotation),
        storyMentionTrigger: Boolean(first.story_mention_trigger),
        commentAutoReply: Boolean(first.comment_auto_reply),
        active: Boolean(first.active),
      };
      saveAutoDmRule(this.rule);
      this.render();
    } catch {
      // Keep local rule if backend unavailable
    }
  }

  private async fetchAiStatus(): Promise<void> {
    try {
      const res = await fetch('/api/ai/status');
      if (!res.ok) throw new Error(`Status HTTP ${res.status}`);
      const data = (await res.json()) as {
        providers: Record<ProviderId, ProviderStatusInfo>;
      };
      this.providerStatus = data.providers;
      this.statusError = '';
      if (this.activeTab === 'ai' || this.activeTab === 'overview') {
        this.render();
      }
    } catch (err) {
      this.statusError =
        err instanceof Error ? err.message : 'Unable to reach AI backend';
    }
  }

  private renderSidebar(): string {
    const allReels = this.getAllReels();
    const items: Array<{ id: DashboardTab; label: string; hint: string }> = [
      { id: 'overview', label: 'Overview', hint: '' },
      { id: 'videos', label: 'Reels & Viral', hint: String(allReels.length) },
      {
        id: 'autodm',
        label: 'AutoDM Studio',
        hint: this.rule.triggerKeyword ? 'READY' : 'EMPTY',
      },
      { id: 'ai', label: 'AI Engine & Fallback', hint: '3' },
    ];

    const prof = this.authStatus.profile;

    return `
      <aside class="dash-sidebar" aria-label="Dashboard sections">
        <div class="dash-side-brand">
          <div class="dash-side-title">FXDM Studio</div>
          <div class="dash-side-sub">${prof ? `@${esc(prof.username)}` : 'Instagram Not Connected'}</div>
        </div>
        ${items
          .map(
            (it) => `
          <button
            type="button"
            class="dash-nav-btn ${this.activeTab === it.id ? 'is-active' : ''}"
            data-tab="${it.id}"
          >
            <span>${it.label}</span>
            ${it.hint ? `<span class="tabular-nums" style="font-size:11px;opacity:0.78">${esc(it.hint)}</span>` : ''}
          </button>`,
          )
          .join('')}
        <div class="dash-side-footer">
          ${
            this.authStatus.connected
              ? `<button type="button" class="ghost-btn" id="btn-side-logout" style="width:100%;margin-bottom:8px">Disconnect IG</button>`
              : `<button type="button" class="gold-btn" id="btn-side-login" style="width:100%;margin-bottom:8px">Login Instagram</button>`
          }
          <div>Primary AI: <strong style="color:var(--highlight)">${esc(PROVIDER_LABELS[this.aiConfig.priorityOrder[0]])}</strong></div>
          <div>Failover: ${esc(PROVIDER_LABELS[this.aiConfig.priorityOrder[1]])} → ${esc(PROVIDER_LABELS[this.aiConfig.priorityOrder[2]])}</div>
        </div>
      </aside>
    `;
  }

  private renderOverview(): string {
    const all = this.getAllReels();
    const latest = all[0] ?? null;
    const prof = this.authStatus.profile;

    const totalLikes = all.reduce((sum, r) => sum + r.likesCount, 0);
    const totalComments = all.reduce((sum, r) => sum + r.commentsCount, 0);
    const scoredReels = all.filter((r) => r.viralHookScore !== null);
    const avgHook =
      scoredReels.length > 0
        ? Math.round(
            scoredReels.reduce((s, r) => s + (r.viralHookScore ?? 0), 0) /
              scoredReels.length,
          )
        : 0;

    const gateLabel =
      this.rule.followGateMode === 'followers_only'
        ? 'Follow-Gate ON (Only if Following)'
        : 'Open Access (Send to Everyone)';

    const top5 = all.slice(0, 5);

    return `
      <div class="dash-topbar">
        <div>
          <h2 class="dash-heading">FXDM Instagram Command</h2>
          <div class="dash-sub">${
            this.authStatus.connected
              ? `Live account @${esc(prof?.username || 'instagram')} · Real Graph API & AI Workspace`
              : 'Connect your Instagram account or upload a local Reel to begin with live data'
          }</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${
            this.authStatus.connected
              ? `<button type="button" class="ghost-btn" id="btn-sync-ig" ${this.mediaBusy ? 'disabled' : ''}>${this.mediaBusy ? 'Syncing IG...' : 'Sync Instagram Media'}</button>`
              : `<button type="button" class="gold-btn" id="btn-ov-ig-login">Login with Instagram</button>`
          }
          <button type="button" class="ghost-btn" data-tab="videos">Reels &amp; Upload</button>
        </div>
      </div>

      ${
        this.mediaNotice
          ? `<div style="font-size:12px;color:var(--gold);padding:8px 12px;background:#100c09;border:1px solid var(--hairline);border-radius:8px">${esc(this.mediaNotice)}</div>`
          : ''
      }

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Instagram Followers</span><span>Live</span></div>
          <div class="kpi-val tabular-nums">${prof?.followers_count !== undefined ? prof.followers_count.toLocaleString() : '—'}</div>
          <div class="kpi-meta">${this.authStatus.connected ? `@${esc(prof?.username || '')}` : 'Login to fetch'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Loaded Reels / Posts</span><span>Real</span></div>
          <div class="kpi-val tabular-nums">${all.length}</div>
          <div class="kpi-meta">${this.igReels.length} IG · ${this.localReels.length} local</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Total Comments</span><span>Triggers</span></div>
          <div class="kpi-val tabular-nums">${totalComments.toLocaleString()}</div>
          <div class="kpi-meta">${totalLikes.toLocaleString()} likes across media</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Avg Viral Hook Score</span><span>AI Audit</span></div>
          <div class="kpi-val tabular-nums">${scoredReels.length > 0 ? `${avgHook}%` : '—'}</div>
          <div class="kpi-meta">${scoredReels.length} AI-scored videos</div>
        </div>
      </div>

      <div class="action-strip">
        <div>
          <div style="font-size:12px;color:var(--text-muted)">
            AutoDM Rule · Keyword ${this.rule.triggerKeyword ? `<strong class="tabular-nums" style="color:var(--highlight)">"${esc(this.rule.triggerKeyword)}"</strong>` : '<span style="color:#fbbf24">Not configured yet</span>'}
          </div>
          <div style="font-size:14px;font-weight:600;color:var(--text);margin-top:2px">${esc(gateLabel)}</div>
        </div>
        <button type="button" class="gold-btn" data-tab="autodm">Configure Real AutoDM →</button>
      </div>

      <div class="dash-split">
        <div class="panel-box">
          <div class="panel-title">
            <span>Viral Hook Scores (Your Reels)</span>
            <span class="tabular-nums" style="font-size:11px;color:var(--text-muted)">${top5.length} shown</span>
          </div>
          ${
            top5.length === 0
              ? `
            <div class="empty-state-box" style="margin-top:8px">
              <div style="font-size:13px;color:var(--text)">No Reels loaded yet</div>
              <div style="font-size:12px;color:var(--text-muted)">Connect Instagram or upload a Reel in "Reels &amp; Viral" to see real viral hook bars.</div>
            </div>
          `
              : `
            <div class="bars-3d">
              ${top5
                .map((r, i) => {
                  const pct = r.viralHookScore ?? 12;
                  return `
                  <div class="bar-col">
                    <span class="bar-pct tabular-nums">${r.viralHookScore !== null ? `${r.viralHookScore}%` : 'N/A'}</span>
                    <div class="bar-prism" style="height:${Math.max(14, Math.round(pct * 1.05))}px"></div>
                    <span class="bar-axis">${esc(r.triggerKeyword || `Reel ${i + 1}`)}</span>
                  </div>
                `;
                })
                .join('')}
            </div>
          `
          }
        </div>

        <div class="panel-box">
          <div class="panel-title">
            <span>Latest Uploaded Video</span>
            <span class="tabular-nums" style="font-size:11px;color:var(--gold)">${latest ? esc(latest.uploadedAt) : 'None'}</span>
          </div>
          ${
            latest
              ? `
            <div style="display:flex;flex-direction:column;gap:10px">
              <div style="font-size:14px;font-weight:600;color:var(--text)">${esc(latest.title)}</div>
              <div style="font-size:12px;color:var(--text-muted);line-height:1.45">${esc(latest.hookAnalysis)}</div>
              <div style="display:flex;gap:14px;font-size:12px;flex-wrap:wrap" class="tabular-nums">
                <span>Hook: <strong style="color:var(--highlight)">${latest.viralHookScore !== null ? `${latest.viralHookScore}/100` : 'Unscored'}</strong></span>
                <span>Viral: <strong style="color:${latest.willGoViral ? '#6ee7b7' : 'var(--text-muted)'}">${latest.willGoViral === null ? 'Pending' : latest.willGoViral ? 'YES' : 'NO'}</strong></span>
                <span>Quality: <strong style="color:var(--gold)">${esc(latest.verdictLabel)}</strong></span>
              </div>
              <button type="button" class="ghost-btn" data-inspect-reel="${esc(latest.id)}" style="align-self:flex-start">Open Video Inspector →</button>
            </div>
          `
              : `
            <div class="empty-state-box">
              <div style="font-size:13px;color:var(--text)">Waiting for your first video</div>
              <div style="font-size:12px;color:var(--text-muted)">Login with Instagram or add a Reel video file to inspect upload time &amp; AI viral score.</div>
              <button type="button" class="gold-btn" data-tab="videos">Add / Analyze Video</button>
            </div>
          `
          }
        </div>
      </div>

      ${
        all.length > 0
          ? `
        <div>
          <div class="panel-title" style="margin-bottom:10px">
            <span>Your Uploaded Instagram Videos (Latest First)</span>
            <button type="button" class="ghost-btn" data-tab="videos" style="padding:5px 10px;font-size:11px">View All</button>
          </div>
          <div class="reels-grid">
            ${all
              .slice(0, 4)
              .map(
                (r) => `
              <button type="button" class="reel-tile" data-inspect-reel="${esc(r.id)}">
                <div class="reel-thumb">
                  <div style="display:flex;justify-content:space-between;font-size:10px;position:relative;z-index:1">
                    <span style="color:var(--highlight);font-weight:600">${r.source === 'instagram' ? 'IG LIVE' : 'UPLOADED'}</span>
                    <span class="tabular-nums" style="color:var(--gold)">${r.durationSec}s</span>
                  </div>
                  <div style="font-size:11px;color:var(--text);font-weight:600;position:relative;z-index:1;line-height:1.25">${esc(r.title)}</div>
                </div>
                <div style="font-size:11px;color:var(--text-muted)" class="tabular-nums">${esc(r.uploadedAt)}</div>
                <div style="display:flex;justify-content:space-between;font-size:11px" class="tabular-nums">
                  <span>Hook <strong style="color:var(--gold)">${r.viralHookScore !== null ? `${r.viralHookScore}%` : '—'}</strong></span>
                  <span style="color:${r.willGoViral ? '#6ee7b7' : 'var(--text-muted)'}">${r.willGoViral === null ? 'Unscored' : r.willGoViral ? 'Viral: YES' : 'Viral: NO'}</span>
                </div>
              </button>
            `,
              )
              .join('')}
          </div>
        </div>
      `
          : ''
      }
    `;
  }

  private renderVideos(): string {
    const all = this.getAllReels();
    const sel = this.getSelectedReel();

    return `
      <div class="dash-topbar">
        <div>
          <h2 class="dash-heading">Instagram Reels &amp; Viral Hook Inspector</h2>
          <div class="dash-sub">Live synced Instagram Reels or real local video uploads — zero dummy records</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          ${
            this.authStatus.connected
              ? `<button type="button" class="ghost-btn" id="btn-vid-sync" ${this.mediaBusy ? 'disabled' : ''}>${this.mediaBusy ? 'Syncing...' : 'Refresh IG Reels'}</button>`
              : `<button type="button" class="gold-btn" id="btn-vid-login">Login with Instagram</button>`
          }
          ${sel ? `<button type="button" class="gold-btn" id="btn-setup-dm-for-reel">Setup AutoDM →</button>` : ''}
        </div>
      </div>

      <div class="dash-split">
        <div class="panel-box" style="display:flex;flex-direction:column;gap:10px">
          <div class="panel-title">
            <span>Uploaded Videos (Latest First)</span>
            <span class="tabular-nums" style="font-size:11px;color:var(--text-muted)">${all.length} total</span>
          </div>
          ${
            all.length === 0
              ? `
            <div class="empty-state-box">
              <div style="font-size:13px;font-weight:600;color:var(--highlight)">No videos loaded yet</div>
              <div style="font-size:12px;color:var(--text-muted)">Log in with Instagram above to pull your real uploaded Reels &amp; timestamps, or upload a Reel video on the right to score it with AI.</div>
            </div>
          `
              : all
                  .map(
                    (r) => `
              <button
                type="button"
                class="reel-tile ${sel && r.id === sel.id ? 'is-selected' : ''}"
                data-select-reel="${esc(r.id)}"
                style="padding:12px"
              >
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%">
                  <span style="font-size:13px;font-weight:600;color:var(--text)">${esc(r.title)}</span>
                  <span class="tabular-nums" style="font-size:11px;color:var(--gold)">${r.viralHookScore !== null ? `${r.viralHookScore}/100` : 'Unscored'}</span>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);width:100%" class="tabular-nums">
                  <span>${r.isLatest ? 'Latest · ' : ''}${esc(r.uploadedAt)}</span>
                  <span>${r.likesCount} likes · ${r.commentsCount} comments</span>
                </div>
                <div style="display:flex;gap:12px;font-size:11px;width:100%">
                  <span style="color:${r.willGoViral ? '#6ee7b7' : 'var(--text-muted)'}">${r.willGoViral === null ? 'Pending AI Check' : `Viral: ${r.willGoViral ? 'YES' : 'NO'}`}</span>
                  <span style="color:var(--highlight)">${esc(r.verdictLabel)}</span>
                </div>
              </button>
            `,
                  )
                  .join('')
          }
        </div>

        <div style="display:flex;flex-direction:column;gap:14px">
          ${
            sel
              ? `
            <div class="panel-box">
              <div class="panel-title">
                <span>Selected Reel Playback &amp; Verdict</span>
                <span class="tabular-nums" style="font-size:11px;color:var(--gold)">${esc(sel.uploadedAt)}</span>
              </div>
              ${
                sel.mediaUrl
                  ? `<video src="${esc(sel.mediaUrl)}" controls playsinline style="width:100%;max-height:220px;border-radius:10px;background:#000;margin-bottom:10px"></video>`
                  : `
                <div class="reel-thumb" style="aspect-ratio:16/8;margin-bottom:12px">
                  <div style="display:flex;justify-content:space-between;font-size:11px">
                    <span style="color:var(--highlight);font-weight:600">${esc(sel.handle)}</span>
                    <span class="tabular-nums" style="color:var(--gold)">00:${String(sel.durationSec).padStart(2, '0')}</span>
                  </div>
                  <div>
                    <div style="font-size:11px;color:var(--gold);text-transform:uppercase;letter-spacing:0.12em">Opening Hook</div>
                    <div style="font-size:14px;font-weight:600;color:var(--text);margin-top:3px">"${esc(sel.hookText)}"</div>
                  </div>
                </div>
              `
              }
              <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
                <button type="button" class="gold-btn" id="btn-audit-selected" ${this.analyzerBusy ? 'disabled' : ''}>
                  ${this.analyzerBusy ? 'Scoring...' : 'Run AI Viral Hook Check on Selected'}
                </button>
                ${sel.permalink ? `<a href="${esc(sel.permalink)}" target="_blank" rel="noopener noreferrer" class="ghost-btn" style="text-decoration:none">View on Instagram ↗</a>` : ''}
                ${sel.source === 'local' ? `<button type="button" class="ghost-btn" id="btn-delete-local" data-del-reel="${esc(sel.id)}">Remove</button>` : ''}
              </div>
              <div style="font-size:12px;color:var(--text-muted);line-height:1.5">${esc(sel.hookAnalysis)}</div>
            </div>
          `
              : ''
          }

          <div class="panel-box">
            <div class="panel-title">
              <span>Upload Real Video &amp; Score Viral Hook (AI)</span>
              <span style="font-size:11px;color:var(--text-muted)">Gemini / Groq / Cloudflare</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:9px">
              <div>
                <label class="dash-label" for="an-video-file">Select Video File (.mp4 / .mov) from Device (optional)</label>
                <input id="an-video-file" class="dash-input" type="file" accept="video/*" style="padding:6px 8px;font-size:12px" />
              </div>
              <div>
                <label class="dash-label" for="an-title">Reel Title</label>
                <input id="an-title" class="dash-input" type="text" placeholder="Enter your Reel title" value="${esc(this.analyzerTitle)}" />
              </div>
              <div>
                <label class="dash-label" for="an-hook">Opening 3-Second Hook Line</label>
                <input id="an-hook" class="dash-input" type="text" placeholder="Enter the exact first line spoken or shown on screen" value="${esc(this.analyzerHook)}" />
              </div>
              <div style="display:grid;grid-template-columns:1fr 110px;gap:8px">
                <div>
                  <label class="dash-label" for="an-caption">Caption / DM CTA</label>
                  <input id="an-caption" class="dash-input" type="text" placeholder="Enter caption and keyword CTA" value="${esc(this.analyzerCaption)}" />
                </div>
                <div>
                  <label class="dash-label" for="an-dur">Duration (s)</label>
                  <input id="an-dur" class="dash-input tabular-nums" type="number" min="3" max="180" value="${this.analyzerDuration}" />
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:2px">
                <button type="button" class="gold-btn" id="btn-run-analyzer" ${this.analyzerBusy ? 'disabled' : ''}>
                  ${this.analyzerBusy ? 'Analyzing via AI...' : 'Analyze Viral Hook with AI'}
                </button>
              </div>
              ${
                this.analyzerError
                  ? `<div style="font-size:12px;color:#fca5a5;background:rgba(220,38,38,0.12);border:1px solid rgba(220,38,38,0.3);padding:8px 10px;border-radius:8px">${esc(this.analyzerError)}</div>`
                  : ''
              }
              ${
                this.analyzerResult
                  ? `
                <div style="background:#0e0b08;border:1px solid var(--hairline);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px">
                  <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px">
                    <strong style="color:var(--highlight)">${esc(this.analyzerResult.verdictLabel)} (${this.analyzerResult.viralHookScore}/100)</strong>
                    <span style="color:var(--gold)">via ${esc(PROVIDER_LABELS[this.analyzerResult.providerUsed])}</span>
                  </div>
                  <div style="font-size:12px;color:var(--text-muted)">
                    Will Go Viral: <strong style="color:${this.analyzerResult.willGoViral ? '#6ee7b7' : '#f87171'}">${this.analyzerResult.willGoViral ? 'YES' : 'NO'}</strong>
                    · Perfect: <strong>${this.analyzerResult.isPerfect ? 'YES' : 'Needs Improvement'}</strong>
                    · Keyword: <strong class="tabular-nums">${esc(this.analyzerResult.recommendedKeyword)}</strong>
                  </div>
                  <div style="font-size:12px;color:var(--text)">${esc(this.analyzerResult.hookStrength)}</div>
                  <div style="font-size:11px;color:var(--gold)">Tip: ${esc(this.analyzerResult.improvementTip)}</div>
                  <button type="button" class="ghost-btn" id="btn-publish-analyzed" style="align-self:flex-start;margin-top:4px">+ Save Video to Reels List</button>
                </div>
              `
                  : ''
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderAutoDm(): string {
    const r = this.rule;
    const all = this.getAllReels();
    const isFollowRequired = r.followGateMode === 'followers_only';

    return `
      <div class="dash-topbar">
        <div>
          <h2 class="dash-heading">Instagram AutoDM Studio</h2>
          <div class="dash-sub">Compose your real DM message, attach links/files/images, choose Follow-Gate mode, and send or save</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          ${this.saveFlash ? `<span style="font-size:12px;color:#6ee7b7">${esc(this.saveFlash)}</span>` : ''}
          <button type="button" class="gold-btn" id="btn-save-rule">Save AutoDM Rule</button>
        </div>
      </div>

      <div class="dash-split">
        <div class="panel-box" style="display:flex;flex-direction:column;gap:12px">
          <div style="display:grid;grid-template-columns:1fr 140px;gap:10px">
            <div>
              <label class="dash-label" for="dm-reel">Target Instagram Reel</label>
              <select id="dm-reel" class="dash-select">
                <option value="all" ${r.reelId === 'all' ? 'selected' : ''}>All Connected Reels</option>
                ${all
                  .map(
                    (item) =>
                      `<option value="${esc(item.id)}" ${r.reelId === item.id ? 'selected' : ''}>${esc(item.title)}</option>`,
                  )
                  .join('')}
              </select>
            </div>
            <div>
              <label class="dash-label" for="dm-keyword">Trigger Keyword</label>
              <input id="dm-keyword" class="dash-input tabular-nums" type="text" placeholder="e.g. FX" value="${esc(r.triggerKeyword)}" />
            </div>
          </div>

          <div>
            <span class="dash-label">Follow-Gate Policy (2 Modes)</span>
            <div class="seg-group">
              <button
                type="button"
                class="seg-btn ${isFollowRequired ? 'is-active' : ''}"
                data-gate="followers_only"
              >
                Only if Following (Gated ON)
              </button>
              <button
                type="button"
                class="seg-btn ${!isFollowRequired ? 'is-active' : ''}"
                data-gate="everyone"
              >
                Send to Everyone (Follow Optional)
              </button>
            </div>
          </div>

          ${
            isFollowRequired
              ? `
            <div>
              <label class="dash-label" for="dm-follow-prompt">Follow-Check Opener (Sent before unlocking resource)</label>
              <textarea id="dm-follow-prompt" class="dash-textarea" rows="2" placeholder="Write your friendly follow-check prompt...">${esc(r.followCheckPrompt)}</textarea>
            </div>
          `
              : ''
          }

          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
              <label class="dash-label" for="dm-primary" style="margin:0">Human-Like DM Message</label>
              <button type="button" class="ghost-btn" id="btn-humanize-dm" style="padding:4px 10px;font-size:11px" ${this.humanizeBusy ? 'disabled' : ''}>
                ${this.humanizeBusy ? 'Humanizing...' : 'Humanize with AI'}
              </button>
            </div>
            <textarea id="dm-primary" class="dash-textarea" rows="3" placeholder="Write the realistic DM you want to send when someone comments...">${esc(r.primaryMessage)}</textarea>
            ${
              this.humanizeNotice
                ? `<div style="font-size:11px;color:var(--gold);margin-top:4px">${esc(this.humanizeNotice)}</div>`
                : ''
            }
          </div>

          <div style="display:grid;grid-template-columns:130px 1fr;gap:10px">
            <div>
              <label class="dash-label" for="dm-res-type">Resource Type</label>
              <select id="dm-res-type" class="dash-select">
                <option value="link" ${r.resourceType === 'link' ? 'selected' : ''}>Direct Link</option>
                <option value="pdf" ${r.resourceType === 'pdf' ? 'selected' : ''}>PDF / File</option>
                <option value="image" ${r.resourceType === 'image' ? 'selected' : ''}>Image Drop</option>
                <option value="video" ${r.resourceType === 'video' ? 'selected' : ''}>Video Asset</option>
              </select>
            </div>
            <div>
              <label class="dash-label" for="dm-res-label">Button / Resource Title</label>
              <input id="dm-res-label" class="dash-input" type="text" placeholder="e.g. Download Guide" value="${esc(r.resourceLabel)}" />
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div>
              <label class="dash-label" for="dm-res-url">Resource Link URL</label>
              <input id="dm-res-url" class="dash-input" type="url" placeholder="https://..." value="${esc(r.resourceUrl)}" />
            </div>
            <div>
              <label class="dash-label" for="dm-file">Attach Image / File</label>
              <input id="dm-file" class="dash-input" type="file" style="padding:6px 8px;font-size:11px" />
              ${r.attachmentName ? `<div style="font-size:11px;color:var(--gold);margin-top:3px">Attached: ${esc(r.attachmentName)}</div>` : ''}
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;padding-top:4px">
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text);cursor:pointer">
              <input type="checkbox" id="chk-rotation" ${r.antiSpamRotation ? 'checked' : ''} />
              <span>Anti-Spam Human Rotation</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text);cursor:pointer">
              <input type="checkbox" id="chk-story" ${r.storyMentionTrigger ? 'checked' : ''} />
              <span>Story Mention Auto-DM</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text);cursor:pointer">
              <input type="checkbox" id="chk-comment-reply" ${r.commentAutoReply ? 'checked' : ''} />
              <span>Auto-Reply Public Comment</span>
            </label>
            <div style="display:flex;align-items:center;gap:8px;font-size:12px">
              <span style="color:var(--text-muted)">Delay:</span>
              <input type="range" id="dm-delay" min="3" max="20" value="${r.humanTypingDelaySec}" style="flex:1;accent-color:var(--gold)" />
              <span class="tabular-nums" style="color:var(--gold)">${r.humanTypingDelaySec}s</span>
            </div>
          </div>
        </div>

        <div class="panel-box" style="display:flex;flex-direction:column;gap:12px">
          <div class="panel-title">
            <span>Live Instagram DM Preview &amp; Dispatch</span>
            <span class="tabular-nums" style="font-size:11px;color:var(--gold)">${r.humanTypingDelaySec}s delay</span>
          </div>

          <div class="seg-group">
            <button type="button" class="seg-btn ${!this.previewAsFollower ? 'is-active' : ''}" data-sim-follower="0">
              Preview: Non-Follower
            </button>
            <button type="button" class="seg-btn ${this.previewAsFollower ? 'is-active' : ''}" data-sim-follower="1">
              Preview: Follower
            </button>
          </div>

          <div style="background:#0b0907;border:1px solid var(--hairline-soft);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;flex:1">
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);border-bottom:1px solid var(--hairline-soft);padding-bottom:8px">
              <span>${this.authStatus.profile ? `@${esc(this.authStatus.profile.username)}` : 'Instagram Direct'}</span>
              <span class="tabular-nums">Keyword: ${r.triggerKeyword ? `"${esc(r.triggerKeyword)}"` : 'Not set'}</span>
            </div>

            ${
              !r.primaryMessage && !r.followCheckPrompt
                ? `<div style="font-size:12px;color:var(--text-muted);margin:auto;text-align:center;padding:24px 12px">Type your DM message or click "Humanize with AI" on the left to preview the live thread.</div>`
                : `
              <div style="align-self:flex-end;background:#262018;border:1px solid var(--hairline-soft);border-radius:12px 12px 2px 12px;padding:8px 12px;max-width:78%;font-size:12px">
                Commented: <strong>${esc(r.triggerKeyword || 'LINK')}</strong>
              </div>
              ${
                isFollowRequired && !this.previewAsFollower
                  ? `
                <div style="align-self:flex-start;background:#1c1712;border:1px solid var(--hairline);border-radius:12px 12px 12px 2px;padding:10px 12px;max-width:85%;font-size:12px;line-height:1.45">
                  <div>${esc(r.followCheckPrompt || 'Follow us first and tap below to unlock your resource.')}</div>
                </div>
              `
                  : `
                <div style="align-self:flex-start;background:#1c1712;border:1px solid var(--hairline);border-radius:12px 12px 12px 2px;padding:10px 12px;max-width:88%;font-size:12px;line-height:1.45">
                  <div>${esc(r.primaryMessage)}</div>
                  ${
                    r.resourceUrl || r.attachmentName || r.resourceLabel
                      ? `
                    <div style="margin-top:10px;background:#110e0a;border:1px solid var(--hairline);border-radius:8px;padding:9px 10px">
                      <div style="font-size:10px;color:var(--gold);text-transform:uppercase;letter-spacing:0.1em">${esc(r.resourceType)}${r.attachmentName ? ` · ${esc(r.attachmentName)}` : ''}</div>
                      ${r.resourceLabel ? `<div style="font-size:12px;font-weight:600;color:var(--highlight);margin-top:2px">${esc(r.resourceLabel)}</div>` : ''}
                      ${r.resourceUrl ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;word-break:break-all">${esc(r.resourceUrl)}</div>` : ''}
                    </div>
                  `
                      : ''
                  }
                </div>
              `
              }
            `
            }
          </div>

          <div style="border-top:1px solid var(--hairline-soft);padding-top:10px;display:flex;flex-direction:column;gap:8px">
            <label class="dash-label" for="dm-dispatch-id" style="margin:0">Send Live Instagram DM (Connected Account)</label>
            <div style="display:flex;gap:8px">
              <input id="dm-dispatch-id" class="dash-input tabular-nums" type="text" placeholder="Target Comment ID or IG User ID" value="${esc(this.dispatchRecipient)}" />
              <button type="button" class="gold-btn" id="btn-send-live-dm" ${this.dispatchBusy || !this.authStatus.connected ? 'disabled' : ''}>
                ${this.dispatchBusy ? 'Sending...' : 'Send Live DM'}
              </button>
            </div>
            ${
              !this.authStatus.connected
                ? `<div style="font-size:11px;color:var(--text-muted)">Login with Instagram to enable real Graph API DM dispatch.</div>`
                : this.dispatchStatus
                  ? `<div style="font-size:11px;color:var(--gold)">${esc(this.dispatchStatus)}</div>`
                  : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  private renderAiEngine(): string {
    const statuses = this.providerStatus;
    const order = this.aiConfig.priorityOrder;

    const getModelFor = (p: ProviderId) =>
      p === 'gemini'
        ? this.aiConfig.geminiModel
        : p === 'groq'
          ? this.aiConfig.groqModel
          : this.aiConfig.cloudflareModel;

    const getAvailableModels = (p: ProviderId): string[] => {
      if (statuses?.[p]?.models?.length) return statuses[p].models;
      if (p === 'gemini') return ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
      if (p === 'groq') return ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
      return [
        '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        '@cf/meta/llama-3.1-8b-instruct-fast',
      ];
    };

    return `
      <div class="dash-topbar">
        <div>
          <h2 class="dash-heading">Backend AI Providers &amp; Fallback System</h2>
          <div class="dash-sub">Server-side routing across Gemini, Groq LPU, and Cloudflare Workers AI (10,000+ Neurons/day)</div>
        </div>
        <button type="button" class="ghost-btn" id="btn-refresh-status">Refresh Backend Status</button>
      </div>

      <div class="action-strip" style="background:rgba(21,18,16,0.9)">
        <div style="font-size:12px;color:var(--text-muted);line-height:1.45">
          All Meta OAuth credentials, token encryption keys, webhook verification secrets, and AI provider keys remain strictly on the server and Worker runtime.
        </div>
      </div>

      ${
        this.statusError
          ? `<div style="font-size:12px;color:#fca5a5">${esc(this.statusError)}</div>`
          : ''
      }

      <div style="display:flex;flex-direction:column;gap:10px">
        ${order
          .map((p, index) => {
            const info = statuses?.[p];
            const configured = info ? info.configured : false;
            const envList =
              info?.envVars.join(' + ') ??
              (p === 'gemini'
                ? 'GEMINI_API_KEY'
                : p === 'groq'
                  ? 'GROQ_API_KEY'
                  : 'CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID');
            const models = getAvailableModels(p);
            const curModel = getModelFor(p);

            return `
            <div class="panel-box" style="display:grid;grid-template-columns:72px 1fr 250px 110px;gap:14px;align-items:center">
              <div>
                <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Priority</div>
                <div class="tabular-nums" style="font-size:18px;font-weight:600;color:var(--gold)">#${index + 1}</div>
              </div>
              <div>
                <div style="display:flex;align-items:center;gap:10px">
                  <strong style="font-size:14px;color:var(--text)">${esc(PROVIDER_LABELS[p])}</strong>
                  <span style="font-size:11px;color:${configured ? '#6ee7b7' : '#fbbf24'}">${configured ? 'Backend Key Ready' : 'Env Var Not Set'}</span>
                </div>
                <div style="font-size:11px;color:var(--text-muted);margin-top:3px">
                  ${p === 'cloudflare' ? '10,000+ Free Neurons/day · ' : ''}Backend Env: <span class="tabular-nums">${esc(envList)}</span>
                </div>
              </div>
              <div>
                <label class="dash-label" for="model-${p}">Model</label>
                <select id="model-${p}" class="dash-select" data-provider-model="${p}">
                  ${models
                    .map(
                      (m) =>
                        `<option value="${esc(m)}" ${m === curModel ? 'selected' : ''}>${esc(m)}</option>`,
                    )
                    .join('')}
                </select>
              </div>
              <div style="display:flex;gap:6px;justify-content:flex-end">
                <button type="button" class="ghost-btn" data-move-up="${p}" ${index === 0 ? 'disabled' : ''} style="padding:6px 10px">↑</button>
                <button type="button" class="ghost-btn" data-move-down="${p}" ${index === order.length - 1 ? 'disabled' : ''} style="padding:6px 10px">↓</button>
              </div>
            </div>
          `;
          })
          .join('')}
      </div>

      <div class="panel-box">
        <div class="panel-title">
          <span>Failover Verification &amp; Routing Trace</span>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:400;color:var(--text-muted);cursor:pointer">
            <input type="checkbox" id="chk-sim-fail" ${this.simulatePrimaryFailure ? 'checked' : ''} />
            <span>Simulate Primary Outage</span>
          </label>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <button type="button" class="gold-btn" id="btn-test-fallback" ${this.testBusy ? 'disabled' : ''}>
            ${this.testBusy ? 'Running Backend Routing Test...' : 'Run Live Failover Test'}
          </button>
          ${this.testSuccessSummary ? `<span style="font-size:12px;color:#6ee7b7">${esc(this.testSuccessSummary)}</span>` : ''}
          ${this.testError ? `<span style="font-size:12px;color:#fca5a5">${esc(this.testError)}</span>` : ''}
        </div>
        ${
          this.testTrace.length > 0
            ? `
          <div style="margin-top:12px;display:flex;flex-direction:column;gap:6px">
            ${this.testTrace
              .map(
                (t) => `
              <div style="display:flex;justify-content:space-between;align-items:center;background:#0e0b08;border:1px solid var(--hairline-soft);border-radius:8px;padding:7px 10px;font-size:12px">
                <span><strong>${esc(PROVIDER_LABELS[t.provider])}</strong> · <span class="tabular-nums" style="color:var(--text-muted)">${esc(t.model)}</span></span>
                <span class="tabular-nums" style="color:${t.status === 'success' ? '#6ee7b7' : t.status === 'failed' ? '#fca5a5' : '#fbbf24'}">
                  ${t.status.toUpperCase()} (${t.latencyMs}ms)${t.reason ? ` — ${esc(t.reason)}` : ''}
                </span>
              </div>
            `,
              )
              .join('')}
          </div>
        `
            : ''
        }
      </div>
    `;
  }

  render(): void {
    const content =
      this.activeTab === 'overview'
        ? this.renderOverview()
        : this.activeTab === 'videos'
          ? this.renderVideos()
          : this.activeTab === 'autodm'
            ? this.renderAutoDm()
            : this.renderAiEngine();

    this.root.innerHTML = `
      ${this.renderSidebar()}
      <div class="dash-main">
        ${content}
      </div>
    `;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.root.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        const t = el.dataset.tab as DashboardTab | undefined;
        if (t) this.setTab(t);
      });
    });

    this.root.querySelector('#btn-side-login')?.addEventListener('click', () => {
      void this.auth.startLogin();
    });
    this.root.querySelector('#btn-ov-ig-login')?.addEventListener('click', () => {
      void this.auth.startLogin();
    });
    this.root.querySelector('#btn-vid-login')?.addEventListener('click', () => {
      void this.auth.startLogin();
    });
    this.root.querySelector('#btn-side-logout')?.addEventListener('click', () => {
      void this.auth.logout();
    });
    this.root.querySelector('#btn-sync-ig')?.addEventListener('click', () => {
      void this.fetchInstagramMedia();
    });
    this.root.querySelector('#btn-vid-sync')?.addEventListener('click', () => {
      void this.fetchInstagramMedia();
    });

    this.root
      .querySelectorAll<HTMLElement>('[data-inspect-reel]')
      .forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.dataset.inspectReel;
          if (id) {
            this.selectedReelId = id;
            this.setTab('videos');
          }
        });
      });

    this.root
      .querySelectorAll<HTMLElement>('[data-select-reel]')
      .forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.dataset.selectReel;
          if (id) {
            this.selectedReelId = id;
            this.render();
          }
        });
      });

    this.root
      .querySelectorAll<HTMLElement>('[data-del-reel]')
      .forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.dataset.delReel;
          if (id) {
            this.localReels = this.localReels.filter((r) => r.id !== id);
            saveUserReels(this.localReels);
            this.selectedReelId = this.getAllReels()[0]?.id ?? '';
            this.render();
          }
        });
      });

    this.root
      .querySelector('#btn-setup-dm-for-reel')
      ?.addEventListener('click', () => {
        const sel = this.getSelectedReel();
        if (sel) {
          this.rule.reelId = sel.id;
          if (sel.triggerKeyword) this.rule.triggerKeyword = sel.triggerKeyword;
          saveAutoDmRule(this.rule);
        }
        this.setTab('autodm');
      });

    this.root
      .querySelector('#btn-audit-selected')
      ?.addEventListener('click', () => {
        const sel = this.getSelectedReel();
        if (sel) {
          this.analyzerTitle = sel.title;
          this.analyzerHook = sel.hookText;
          this.analyzerCaption = sel.caption;
          this.analyzerDuration = sel.durationSec;
          void this.runReelAnalysis(sel.id);
        }
      });

    // Video upload from local device
    const anVideoFile =
      this.root.querySelector<HTMLInputElement>('#an-video-file');
    anVideoFile?.addEventListener('change', () => {
      const f = anVideoFile.files?.[0];
      if (!f) return;
      if (this.uploadedVideoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(this.uploadedVideoUrl);
      }
      this.uploadedVideoUrl = URL.createObjectURL(f);
      if (!this.analyzerTitle) {
        this.analyzerTitle = f.name.replace(/\.[^.]+$/, '');
      }
      // Read real video duration
      const probe = document.createElement('video');
      probe.preload = 'metadata';
      probe.src = this.uploadedVideoUrl;
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          this.analyzerDuration = Math.round(probe.duration);
          const durEl = this.root.querySelector<HTMLInputElement>('#an-dur');
          if (durEl) durEl.value = String(this.analyzerDuration);
        }
      };
      this.render();
    });

    const anTitle = this.root.querySelector<HTMLInputElement>('#an-title');
    const anHook = this.root.querySelector<HTMLInputElement>('#an-hook');
    const anCaption = this.root.querySelector<HTMLInputElement>('#an-caption');
    const anDur = this.root.querySelector<HTMLInputElement>('#an-dur');

    anTitle?.addEventListener('input', () => {
      this.analyzerTitle = anTitle.value;
    });
    anHook?.addEventListener('input', () => {
      this.analyzerHook = anHook.value;
    });
    anCaption?.addEventListener('input', () => {
      this.analyzerCaption = anCaption.value;
    });
    anDur?.addEventListener('input', () => {
      this.analyzerDuration = Number(anDur.value) || 28;
    });

    this.root
      .querySelector('#btn-run-analyzer')
      ?.addEventListener('click', () => {
        void this.runReelAnalysis();
      });

    this.root
      .querySelector('#btn-publish-analyzed')
      ?.addEventListener('click', () => {
        if (!this.analyzerResult) return;
        const now = new Date();
        const timeStr = now.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        const newItem: ReelItem = {
          id: `local-${Date.now()}`,
          source: 'local',
          title: this.analyzerTitle.trim() || 'Uploaded Reel',
          handle: this.authStatus.profile?.username
            ? `@${this.authStatus.profile.username}`
            : '@local',
          uploadedAt: `Today · ${timeStr}`,
          isLatest: true,
          durationSec: this.analyzerDuration,
          mediaUrl: this.uploadedVideoUrl || undefined,
          likesCount: 0,
          commentsCount: 0,
          hookText: this.analyzerHook.trim() || 'Custom opening hook',
          caption: this.analyzerCaption.trim(),
          viralHookScore: this.analyzerResult.viralHookScore,
          willGoViral: this.analyzerResult.willGoViral,
          isPerfect: this.analyzerResult.isPerfect,
          verdictLabel: this.analyzerResult.verdictLabel,
          hookAnalysis: `${this.analyzerResult.hookStrength} ${this.analyzerResult.improvementTip}`,
          triggerKeyword: this.analyzerResult.recommendedKeyword,
        };
        this.localReels = [
          newItem,
          ...this.localReels.map((r) => ({ ...r, isLatest: false })),
        ];
        this.selectedReelId = newItem.id;
        saveUserReels(this.localReels);
        this.analyzerResult = null;
        this.analyzerTitle = '';
        this.analyzerHook = '';
        this.analyzerCaption = '';
        this.uploadedVideoUrl = '';
        this.render();
      });

    // AutoDM Studio bindings
    this.root
      .querySelectorAll<HTMLElement>('[data-gate]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.gate as FollowGateMode | undefined;
          if (mode) {
            this.rule.followGateMode = mode;
            saveAutoDmRule(this.rule);
            this.render();
          }
        });
      });

    this.root
      .querySelectorAll<HTMLElement>('[data-sim-follower]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          this.previewAsFollower = btn.dataset.simFollower === '1';
          this.render();
        });
      });

    const dmReel = this.root.querySelector<HTMLSelectElement>('#dm-reel');
    const dmKw = this.root.querySelector<HTMLInputElement>('#dm-keyword');
    const dmFollowPrompt =
      this.root.querySelector<HTMLTextAreaElement>('#dm-follow-prompt');
    const dmPrimary =
      this.root.querySelector<HTMLTextAreaElement>('#dm-primary');
    const dmResType = this.root.querySelector<HTMLSelectElement>('#dm-res-type');
    const dmResLabel =
      this.root.querySelector<HTMLInputElement>('#dm-res-label');
    const dmResUrl = this.root.querySelector<HTMLInputElement>('#dm-res-url');
    const dmFile = this.root.querySelector<HTMLInputElement>('#dm-file');
    const dmDelay = this.root.querySelector<HTMLInputElement>('#dm-delay');
    const chkRot = this.root.querySelector<HTMLInputElement>('#chk-rotation');
    const chkStory = this.root.querySelector<HTMLInputElement>('#chk-story');
    const chkReply =
      this.root.querySelector<HTMLInputElement>('#chk-comment-reply');
    const dmDispatchId =
      this.root.querySelector<HTMLInputElement>('#dm-dispatch-id');

    dmReel?.addEventListener('change', () => {
      this.rule.reelId = dmReel.value;
    });
    dmKw?.addEventListener('input', () => {
      this.rule.triggerKeyword = dmKw.value.toUpperCase();
    });
    dmFollowPrompt?.addEventListener('input', () => {
      this.rule.followCheckPrompt = dmFollowPrompt.value;
    });
    dmPrimary?.addEventListener('input', () => {
      this.rule.primaryMessage = dmPrimary.value;
    });
    dmResType?.addEventListener('change', () => {
      this.rule.resourceType = dmResType.value as AutoDmRule['resourceType'];
    });
    dmResLabel?.addEventListener('input', () => {
      this.rule.resourceLabel = dmResLabel.value;
    });
    dmResUrl?.addEventListener('input', () => {
      this.rule.resourceUrl = dmResUrl.value;
    });
    dmFile?.addEventListener('change', () => {
      const f = dmFile.files?.[0];
      if (f) {
        this.rule.attachmentName = f.name;
        this.render();
      }
    });
    dmDelay?.addEventListener('input', () => {
      this.rule.humanTypingDelaySec = Number(dmDelay.value) || 8;
      this.render();
    });
    chkRot?.addEventListener('change', () => {
      this.rule.antiSpamRotation = chkRot.checked;
    });
    chkStory?.addEventListener('change', () => {
      this.rule.storyMentionTrigger = chkStory.checked;
    });
    chkReply?.addEventListener('change', () => {
      this.rule.commentAutoReply = chkReply.checked;
    });
    dmDispatchId?.addEventListener('input', () => {
      this.dispatchRecipient = dmDispatchId.value;
    });

    this.root.querySelector('#btn-save-rule')?.addEventListener('click', () => {
      void this.saveRuleToBackend();
    });

    this.root
      .querySelector('#btn-humanize-dm')
      ?.addEventListener('click', () => {
        void this.runHumanizeDm();
      });

    this.root
      .querySelector('#btn-send-live-dm')
      ?.addEventListener('click', () => {
        void this.sendLiveInstagramDm();
      });

    // AI Engine bindings
    this.root
      .querySelector('#btn-refresh-status')
      ?.addEventListener('click', () => {
        void this.fetchAiStatus();
      });

    this.root
      .querySelectorAll<HTMLSelectElement>('[data-provider-model]')
      .forEach((sel) => {
        sel.addEventListener('change', () => {
          const p = sel.dataset.providerModel as ProviderId;
          if (p === 'gemini') this.aiConfig.geminiModel = sel.value;
          if (p === 'groq') this.aiConfig.groqModel = sel.value;
          if (p === 'cloudflare') this.aiConfig.cloudflareModel = sel.value;
          saveAiConfig(this.aiConfig);
        });
      });

    this.root
      .querySelectorAll<HTMLElement>('[data-move-up]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.moveUp as ProviderId;
          const idx = this.aiConfig.priorityOrder.indexOf(p);
          if (idx > 0) {
            const arr = [...this.aiConfig.priorityOrder];
            [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
            this.aiConfig.priorityOrder = arr;
            saveAiConfig(this.aiConfig);
            this.render();
          }
        });
      });

    this.root
      .querySelectorAll<HTMLElement>('[data-move-down]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.moveDown as ProviderId;
          const idx = this.aiConfig.priorityOrder.indexOf(p);
          if (idx >= 0 && idx < this.aiConfig.priorityOrder.length - 1) {
            const arr = [...this.aiConfig.priorityOrder];
            [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
            this.aiConfig.priorityOrder = arr;
            saveAiConfig(this.aiConfig);
            this.render();
          }
        });
      });

    const simFail = this.root.querySelector<HTMLInputElement>('#chk-sim-fail');
    simFail?.addEventListener('change', () => {
      this.simulatePrimaryFailure = simFail.checked;
    });

    this.root
      .querySelector('#btn-test-fallback')
      ?.addEventListener('click', () => {
        void this.runFallbackTest();
      });
  }

  private async runReelAnalysis(updateExistingId?: string): Promise<void> {
    this.analyzerBusy = true;
    this.analyzerError = '';
    this.render();
    try {
      const res = await fetch('/api/ai/analyze-reel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: this.analyzerTitle,
          hookText: this.analyzerHook,
          caption: this.analyzerCaption,
          durationSec: this.analyzerDuration,
          priorityOrder: this.aiConfig.priorityOrder,
          geminiModel: this.aiConfig.geminiModel,
          groqModel: this.aiConfig.groqModel,
          cloudflareModel: this.aiConfig.cloudflareModel,
        }),
      });
      const payload = (await res.json()) as {
        error?: string;
        data?: {
          viralHookScore: number;
          willGoViral: boolean;
          isPerfect: boolean;
          verdictLabel: string;
          hookStrength: string;
          retentionRisk: string;
          recommendedKeyword: string;
          improvementTip: string;
        };
        providerUsed?: ProviderId;
        modelUsed?: string;
      };
      if (!res.ok || !payload.data) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }

      if (updateExistingId) {
        const update = (list: ReelItem[]) =>
          list.map((r) =>
            r.id === updateExistingId
              ? {
                  ...r,
                  viralHookScore: payload.data!.viralHookScore,
                  willGoViral: payload.data!.willGoViral,
                  isPerfect: payload.data!.isPerfect,
                  verdictLabel: payload.data!.verdictLabel,
                  hookAnalysis: `${payload.data!.hookStrength} ${payload.data!.improvementTip}`,
                  triggerKeyword: payload.data!.recommendedKeyword,
                }
              : r,
          );
        this.igReels = update(this.igReels);
        this.localReels = update(this.localReels);
        saveUserReels(this.localReels);
      } else {
        this.analyzerResult = {
          ...payload.data,
          providerUsed: payload.providerUsed ?? this.aiConfig.priorityOrder[0],
          modelUsed: payload.modelUsed ?? '',
        };
      }
    } catch (err) {
      this.analyzerError =
        err instanceof Error ? err.message : 'Analysis request failed';
    } finally {
      this.analyzerBusy = false;
      this.render();
    }
  }

  private async runHumanizeDm(): Promise<void> {
    this.humanizeBusy = true;
    this.humanizeNotice = '';
    this.render();
    try {
      const res = await fetch('/api/ai/humanize-dm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftMessage: this.rule.primaryMessage,
          resourceLink: this.rule.resourceUrl,
          resourceLabel: this.rule.resourceLabel,
          followGateMode: this.rule.followGateMode,
          triggerKeyword: this.rule.triggerKeyword,
          tone: this.dmTone,
          priorityOrder: this.aiConfig.priorityOrder,
          geminiModel: this.aiConfig.geminiModel,
          groqModel: this.aiConfig.groqModel,
          cloudflareModel: this.aiConfig.cloudflareModel,
        }),
      });
      const payload = (await res.json()) as {
        error?: string;
        data?: {
          primaryDm: string;
          followCheckPrompt: string;
          variations: string[];
          humanScore: number;
        };
        providerUsed?: ProviderId;
      };
      if (!res.ok || !payload.data) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }
      this.rule.primaryMessage = payload.data.primaryDm;
      if (payload.data.followCheckPrompt) {
        this.rule.followCheckPrompt = payload.data.followCheckPrompt;
      }
      if (payload.data.variations?.[0]) {
        this.rule.variationMessage = payload.data.variations[0];
      }
      saveAutoDmRule(this.rule);
      this.humanizeNotice = `Humanized via ${PROVIDER_LABELS[payload.providerUsed ?? 'gemini']} · Naturalness ${payload.data.humanScore}/100`;
    } catch (err) {
      this.humanizeNotice =
        err instanceof Error ? err.message : 'Humanize failed';
    } finally {
      this.humanizeBusy = false;
      this.render();
    }
  }

  private async sendLiveInstagramDm(): Promise<void> {
    if (!this.dispatchRecipient.trim()) {
      this.dispatchStatus = 'Enter a target Comment ID or Instagram User ID first.';
      this.render();
      return;
    }
    const text = [
      this.rule.primaryMessage,
      this.rule.resourceUrl ? `\n${this.rule.resourceLabel || 'Resource'}: ${this.rule.resourceUrl}` : '',
    ]
      .join('')
      .trim();

    if (!text) {
      this.dispatchStatus = 'Write a DM message first.';
      this.render();
      return;
    }

    this.dispatchBusy = true;
    this.dispatchStatus = '';
    this.render();
    try {
      const target = this.dispatchRecipient.trim();
      const res = await fetch('/api/instagram/send-dm', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          commentId: target.length > 14 ? target : undefined,
          recipientId: target.length <= 14 ? target : undefined,
          text,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; messageId?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      this.dispatchStatus = `Sent live Instagram DM (ID: ${data.messageId || 'ok'})`;
    } catch (err) {
      this.dispatchStatus =
        err instanceof Error ? err.message : 'Instagram DM dispatch failed';
    } finally {
      this.dispatchBusy = false;
      this.render();
    }
  }

  private async runFallbackTest(): Promise<void> {
    this.testBusy = true;
    this.testError = '';
    this.testSuccessSummary = '';
    this.testTrace = [];
    this.render();
    try {
      const res = await fetch('/api/ai/test-fallback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          priorityOrder: this.aiConfig.priorityOrder,
          simulateFailProviders: this.simulatePrimaryFailure
            ? [this.aiConfig.priorityOrder[0]]
            : [],
          geminiModel: this.aiConfig.geminiModel,
          groqModel: this.aiConfig.groqModel,
          cloudflareModel: this.aiConfig.cloudflareModel,
        }),
      });
      const payload = (await res.json()) as {
        error?: string;
        providerUsed?: ProviderId;
        modelUsed?: string;
        attempts?: AttemptTrace[];
        data?: { status: string; note: string };
      };
      this.testTrace = payload.attempts ?? [];
      if (!res.ok || !payload.data) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }
      this.testSuccessSummary = `Succeeded via ${PROVIDER_LABELS[payload.providerUsed!]} (${payload.modelUsed}): ${payload.data.note}`;
    } catch (err) {
      this.testError =
        err instanceof Error ? err.message : 'Failover test failed';
    } finally {
      this.testBusy = false;
      this.render();
    }
  }

  private async saveRuleToBackend(): Promise<void> {
    const kw = this.rule.triggerKeyword.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,32}$/.test(kw)) {
      this.saveFlash = 'Keyword must be 1-32 letters/numbers';
      this.render();
      return;
    }
    this.rule.triggerKeyword = kw;

    if (!this.rule.primaryMessage.trim()) {
      this.saveFlash = 'Write a DM message before saving';
      this.render();
      return;
    }

    const url = this.rule.resourceUrl.trim();
    if (url && !/^https?:\/\/\S+$/i.test(url)) {
      this.saveFlash = 'Resource URL must start with http:// or https://';
      this.render();
      return;
    }

    this.rule.active = true;
    saveAutoDmRule(this.rule);

    if (this.authStatus.connected) {
      try {
        const res = await fetch('/api/rules', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.rule),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        this.saveFlash = res.ok && data.ok ? 'Saved & synced to DB' : data.error || 'Saved locally';
      } catch {
        this.saveFlash = 'Saved locally';
      }
    } else {
      this.saveFlash = 'Saved locally (login to sync webhook DB)';
    }

    this.render();
    setTimeout(() => {
      this.saveFlash = '';
      if (this.activeTab === 'autodm') this.render();
    }, 2600);
  }
}
