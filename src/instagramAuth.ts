import type { AuthStatusResponse } from './data.ts';

export class InstagramAuthClient {
  private popup: Window | null = null;
  private pollTimer: number | null = null;
  private channel: BroadcastChannel | null = null;
  private status: AuthStatusResponse = {
    connected: false,
    oauthConfigured: false,
    redirectUri: `${window.location.origin}/api/auth/callback`,
    profile: null,
  };
  private listeners = new Set<(st: AuthStatusResponse) => void>();
  private feedbackListeners = new Set<(msg: string, isError: boolean) => void>();

  constructor() {
    window.addEventListener('message', this.handleMessage);
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('fxdm_oauth');
      this.channel.onmessage = (ev) => {
        this.processAuthPayload(ev.data as { type?: string; error?: string } | null);
      };
    }
  }

  getStatus(): AuthStatusResponse {
    return this.status;
  }

  onChange(cb: (st: AuthStatusResponse) => void): () => void {
    this.listeners.add(cb);
    cb(this.status);
    return () => this.listeners.delete(cb);
  }

  onFeedback(cb: (msg: string, isError: boolean) => void): () => void {
    this.feedbackListeners.add(cb);
    return () => this.feedbackListeners.delete(cb);
  }

  private emitStatus() {
    for (const cb of this.listeners) cb(this.status);
  }

  private emitFeedback(msg: string, isError: boolean) {
    for (const cb of this.feedbackListeners) cb(msg, isError);
  }

  async refreshStatus(): Promise<AuthStatusResponse> {
    try {
      const res = await fetch('/api/auth/status', { credentials: 'include' });
      if (res.ok) {
        this.status = (await res.json()) as AuthStatusResponse;
        this.emitStatus();
      }
    } catch {
      // Keep last known status
    }
    return this.status;
  }

  async startLogin(): Promise<void> {
    this.emitFeedback('Connecting securely to Meta Instagram OAuth...', false);
    const popup = window.open(
      '/api/auth/instagram',
      'instagram_oauth_popup',
      'width=600,height=740,scrollbars=yes,resizable=yes',
    );
    if (!popup) {
      window.location.href = '/api/auth/instagram';
      return;
    }

    this.popup = popup;
    this.startPolling();
  }

  async logout(): Promise<void> {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      await this.refreshStatus();
      this.emitFeedback('Disconnected Instagram session.', false);
    }
  }

  private startPolling() {
    this.stopPolling();
    this.pollTimer = window.setInterval(async () => {
      if (!this.popup || !this.popup.closed) return;
      this.stopPolling();
      this.popup = null;
      const st = await this.refreshStatus();
      if (st.connected) {
        this.emitFeedback(
          `Connected Instagram as @${st.profile?.username || 'account'}`,
          false,
        );
      } else {
        this.emitFeedback('Instagram login window closed.', false);
      }
    }, 500);
  }

  private stopPolling() {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private processAuthPayload(data: { type?: string; error?: string } | null) {
    if (!data) return;
    if (data.type === 'OAUTH_AUTH_SUCCESS') {
      this.stopPolling();
      if (this.popup && !this.popup.closed) {
        try {
          this.popup.close();
        } catch {
          // ignore
        }
      }
      this.popup = null;
      void this.refreshStatus().then((st) => {
        this.emitFeedback(
          `Connected Instagram as @${st.profile?.username || 'account'}`,
          false,
        );
      });
    } else if (data.type === 'OAUTH_AUTH_ERROR') {
      this.stopPolling();
      this.popup = null;
      this.emitFeedback(data.error || 'Instagram authentication failed.', true);
    }
  }

  private handleMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (!this.popup || event.source !== this.popup) return;
    this.processAuthPayload(event.data as { type?: string; error?: string } | null);
  };

  dispose() {
    this.stopPolling();
    this.channel?.close();
    this.channel = null;
    window.removeEventListener('message', this.handleMessage);
  }
}
