import { FxdmDashboard } from './dashboard.ts';
import type { DashboardTab, ProviderId, ProviderStatusInfo } from './data.ts';
import { FibreEngine } from './fibreEngine.ts';
import { InstagramAuthClient } from './instagramAuth.ts';
import {
  Track,
  clamp01,
  easeOutCubic,
  scrollToTau,
  smoothstep,
} from './keyframes.ts';
import { createScrambleTarget, tickScramble } from './scramble.ts';
import { FxdmThreeCore } from './threeStage.ts';

const dashTiltTrack = new Track([
  [19.3, 0.0],
  [20.2, 0.45],
  [21.4, 0.85],
  [22.6, 1.0],
]);

function scrollToStory(fraction: number): void {
  const maxScroll = Math.max(
    1,
    document.documentElement.scrollHeight - window.innerHeight,
  );
  window.scrollTo({
    top: Math.round(clamp01(fraction) * maxScroll),
    behavior: 'smooth',
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById(
    'fibre-canvas',
  ) as HTMLCanvasElement | null;
  const nav = document.getElementById('nav') as HTMLElement;
  const navIgBtn = document.getElementById('nav-ig-btn') as HTMLElement;
  const navIgLabel = document.getElementById('nav-ig-label') as HTMLElement;

  const hero = document.getElementById('hero') as HTMLElement;
  const heroCopy = document.getElementById('hero-copy') as HTMLElement;
  const heroIgBtn = document.getElementById('hero-ig-login') as HTMLElement;
  const heroIgBtnText = document.getElementById(
    'hero-ig-btn-text',
  ) as HTMLElement;
  const heroStudioBtn = document.getElementById(
    'hero-btn-studio',
  ) as HTMLElement;
  const heroAuthFeedback = document.getElementById(
    'hero-auth-feedback',
  ) as HTMLElement;
  const heroIgStatusTag = document.getElementById(
    'hero-ig-status-tag',
  ) as HTMLElement;
  const heroPanelBody = document.getElementById(
    'hero-panel-body',
  ) as HTMLElement;

  const secB = document.getElementById('section-b') as HTMLElement;
  const secBCopy = document.getElementById('secb-copy') as HTMLElement;
  const secC = document.getElementById('section-c') as HTMLElement;

  const dashWrap = document.getElementById('dashboard-wrap') as HTMLElement;
  const dashCard = document.getElementById('dashboard-card') as HTMLElement;
  const scrollCue = document.getElementById('scroll-cue') as HTMLElement;

  const auth = new InstagramAuthClient();
  const dashboard = new FxdmDashboard(dashCard, auth);
  const engine = canvas ? new FibreEngine(canvas) : null;
  const hero3dEl = document.getElementById('hero-3d-stage');
  const threeCore = hero3dEl ? new FxdmThreeCore(hero3dEl) : null;

  let aiProviders: Record<ProviderId, ProviderStatusInfo> | null = null;
  let wasConnected = false;

  const renderHeroPanel = () => {
    const st = auth.getStatus();
    if (st.connected && st.profile) {
      navIgLabel.textContent = `@${st.profile.username.toUpperCase()}`;
      heroIgBtnText.textContent = `CONNECTED · @${st.profile.username.toUpperCase()}`;
      heroIgStatusTag.textContent = 'Live Connected';
      heroIgStatusTag.style.color = '#6ee7b7';
    } else {
      navIgLabel.textContent = 'LOGIN WITH INSTAGRAM';
      heroIgBtnText.textContent = 'LOGIN WITH INSTAGRAM';
      heroIgStatusTag.textContent = st.oauthConfigured
        ? 'Ready for Login'
        : 'OAuth Secrets Needed';
      heroIgStatusTag.style.color = st.oauthConfigured ? '#e7bd64' : '#fbbf24';
    }

    const gemReady = aiProviders?.gemini?.configured;
    const groqReady = aiProviders?.groq?.configured;
    const cfReady = aiProviders?.cloudflare?.configured;

    heroPanelBody.innerHTML = `
      <div class="hero-stat-row">
        <span style="color:var(--text-muted)">Instagram Account</span>
        <strong style="color:${st.connected ? '#6ee7b7' : 'var(--highlight)'}">
          ${st.connected && st.profile ? `@${st.profile.username}` : 'Not Connected'}
        </strong>
      </div>
      <div class="hero-stat-row">
        <span style="color:var(--text-muted)">Real Followers / Media</span>
        <strong class="tabular-nums" style="color:var(--gold)">
          ${st.connected && st.profile ? `${st.profile.followers_count ?? 0} · ${st.profile.media_count ?? 0} posts` : 'Connect to sync'}
        </strong>
      </div>
      <div class="hero-stat-row">
        <span style="color:var(--text-muted)">AI Routing Stack</span>
        <span class="tabular-nums" style="font-size:12px;color:var(--text)">
          <span style="color:${gemReady ? '#6ee7b7' : '#fbbf24'}">Gemini</span> ·
          <span style="color:${groqReady ? '#6ee7b7' : '#fbbf24'}">Groq</span> ·
          <span style="color:${cfReady ? '#6ee7b7' : '#fbbf24'}">CF 10K</span>
        </span>
      </div>
      <div style="font-size:12px;color:var(--text-muted);line-height:1.45;padding-top:4px">
        Zero dummy records. All Reels, timestamps, viral scores, and AutoDM dispatches come strictly from your connected account or uploaded video files.
      </div>
    `;
  };

    auth.onChange((st) => {
    renderHeroPanel();
    if (!wasConnected && st.connected) {
      wasConnected = true;
      jumpToDashboard('overview');
    } else if (!st.connected) {
      wasConnected = false;
    }
  });
  auth.onFeedback((msg, isError) => {
    heroAuthFeedback.textContent = msg;
    heroAuthFeedback.style.color = isError ? '#fca5a5' : '#e7bd64';
  });

  if (window.location.hash === '#dashboard') {
    setTimeout(() => scrollToStory(1.0), 120);
  }

  void auth.refreshStatus();
  void fetch('/api/ai/status')
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { providers?: Record<ProviderId, ProviderStatusInfo> } | null) => {
      if (d?.providers) {
        aiProviders = d.providers;
        renderHeroPanel();
      }
    })
    .catch(() => {});

  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedQuery.matches;
  reducedQuery.addEventListener('change', (e) => {
    reducedMotion = e.matches;
  });

  // Scramble targets
  const heroScrambles = [
    createScrambleTarget(
      document.querySelector('#hero-eyebrow .eyebrow-label') as HTMLElement,
      0,
    ),
    createScrambleTarget(
      document.getElementById('hero-h1-l1') as HTMLElement,
      0.04,
    ),
    createScrambleTarget(
      document.getElementById('hero-h1-l2') as HTMLElement,
      0.27,
    ),
  ];

  const secBScrambles = [
    createScrambleTarget(
      document.querySelector('#secb-eyebrow .eyebrow-label') as HTMLElement,
      0,
    ),
    createScrambleTarget(
      document.getElementById('secb-h2-l1') as HTMLElement,
      0.05,
    ),
    createScrambleTarget(
      document.getElementById('secb-h2-l2') as HTMLElement,
      0.27,
    ),
  ];

  const secCScrambles = [
    createScrambleTarget(
      document.querySelector('#secc-eyebrow .eyebrow-label') as HTMLElement,
      0,
    ),
    createScrambleTarget(
      document.getElementById('secc-h2-l1') as HTMLElement,
      0.05,
    ),
    createScrambleTarget(
      document.getElementById('secc-h2-l2') as HTMLElement,
      0.27,
    ),
  ];

  const jumpToDashboard = (tab: DashboardTab) => {
    dashboard.setTab(tab);
    scrollToStory(1.0);
  };

  document.getElementById('nav-brand')?.addEventListener('click', (e) => {
    e.preventDefault();
    scrollToStory(0);
  });

  document.querySelectorAll<HTMLElement>('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.jump;
      if (target === 'hero') scrollToStory(0);
      else if (target === 'videos') jumpToDashboard('videos');
      else if (target === 'autodm') jumpToDashboard('autodm');
      else if (target === 'ai') jumpToDashboard('ai');
    });
  });

  const onIgPrimaryClick = () => {
    const st = auth.getStatus();
    if (st.connected) {
      jumpToDashboard('overview');
    } else {
      void auth.startLogin();
    }
  };

  navIgBtn.addEventListener('click', onIgPrimaryClick);
  heroIgBtn.addEventListener('click', onIgPrimaryClick);
  heroStudioBtn.addEventListener('click', () => jumpToDashboard('overview'));

  const onResize = () => {
    engine?.resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  const startTime = performance.now();
  let prevTime = startTime;
  let sSm = 0;

  let secBStart: number | null = null;
  let secCStart: number | null = null;

  let rafId = 0;
  let timerId = 0;

  const frame = (now: number) => {
    const dtMs = Math.min(64, Math.max(0.5, now - prevTime));
    prevTime = now;
    const elapsedSec = (now - startTime) * 0.001;

    const k = Math.max(1, 0.22 * window.innerHeight);
    const sTarget = Math.min(18, Math.max(0, window.scrollY / k));

    if (reducedMotion) {
      sSm = sTarget;
    } else {
      const decay = Math.exp(-dtMs / 150);
      sSm = sTarget + (sSm - sTarget) * decay;
    }

    const tau = scrollToTau(sSm);
    const intro = reducedMotion ? 10.0 : elapsedSec;

    if (engine && engine.supported) {
      engine.render(tau, intro, elapsedSec, reducedMotion);
    }

    const navOp = smoothstep(0.067, 0.13, intro);
    nav.style.opacity = String(navOp);

    scrollCue.style.opacity =
      sSm > 0.3 ? '0' : String(smoothstep(1.0, 1.5, intro));

    // Hero intro & exit
    const heroScrambleT = Math.max(0, intro - 0.13);
    for (const st of heroScrambles) {
      tickScramble(st, heroScrambleT, reducedMotion);
    }

    const wipeT = easeOutCubic((intro - 0.83) / (1.13 - 0.83));
    const wipeRightPct = (1 - wipeT) * 100;
    heroIgBtn.style.clipPath = `inset(0 ${wipeRightPct.toFixed(2)}% 0 0 round 9999px)`;

    heroCopy.style.opacity = String(smoothstep(0.97, 1.3, intro));
    heroStudioBtn.style.opacity = String(smoothstep(1.17, 1.3, intro));

    const heroExit = smoothstep(3.6, 3.95, tau);
    const heroOp = 1 - heroExit;
    const portrait =
      window.innerWidth <= 820 || window.innerWidth < window.innerHeight;
    const heroBaseY = portrait ? '0px' : '-50%';
    hero.style.opacity = String(heroOp);
    if (heroExit < 0.005) {
      hero.style.transform = portrait ? 'none' : 'translateY(-50%)';
    } else {
      hero.style.transform = `translate3d(0, calc(${heroBaseY} - ${(heroExit * 68).toFixed(2)}vh), 0)`;
    }
    hero.classList.toggle('is-interactive', heroOp > 0.2);

    // Section B
    if (tau >= 4.8) {
      if (secBStart === null) secBStart = elapsedSec;
    } else if (tau < 4.55) {
      secBStart = null;
    }
    const secBExit = smoothstep(7.0, 7.9, tau);
    const secBActive = tau >= 4.8 && secBExit < 1;

    if (secBStart !== null && secBActive) {
      const localSec = elapsedSec - secBStart;
      for (const st of secBScrambles) {
        tickScramble(st, localSec, reducedMotion);
      }
      const copyIn = smoothstep(0.25, 0.6, localSec);
      const op = (1 - secBExit) * smoothstep(0.0, 0.18, localSec);
      secBCopy.style.opacity = String(copyIn);
      secB.style.opacity = String(op);
      secB.style.transform = `translate3d(0, ${(-secBExit * 48).toFixed(2)}vh, 0)`;
    } else {
      secB.style.opacity = '0';
    }

    // Section C
    if (tau >= 14.0) {
      if (secCStart === null) secCStart = elapsedSec;
    } else if (tau < 13.75) {
      secCStart = null;
    }
    const secCExit = smoothstep(15.75, 16.45, tau);
    const secCActive = tau >= 14.0 && secCExit < 1;
    const baseTx = portrait ? '0px' : '-50%';

    if (secCStart !== null && secCActive) {
      const localSec = elapsedSec - secCStart;
      for (const st of secCScrambles) {
        tickScramble(st, localSec, reducedMotion);
      }
      const op = (1 - secCExit) * smoothstep(0.0, 0.18, localSec);
      secC.style.opacity = String(op);
      secC.style.transform = `translate3d(${baseTx}, ${(-secCExit * 42).toFixed(2)}vh, 0)`;
    } else {
      secC.style.opacity = '0';
    }

    // Dashboard rising with crisp zero-transform snap when settled (prevents subpixel text blur!)
    const dashProg = dashTiltTrack.eval(tau);
    const dashOp = smoothstep(19.3, 20.1, tau);
    dashWrap.style.opacity = String(dashOp);

    if (dashProg >= 0.995) {
      dashCard.style.transform = 'none';
    } else {
      const dashY = (1 - dashProg) * 58;
      const dashRotX = (1 - dashProg) * 22;
      dashCard.style.transform = `translate3d(0, ${dashY.toFixed(2)}vh, 0) rotateX(${dashRotX.toFixed(2)}deg)`;
    }
    dashWrap.classList.toggle('is-active', dashProg > 0.25);

    if (engine?.isSoftwareGl) {
      timerId = window.setTimeout(() => {
        rafId = requestAnimationFrame(frame);
      }, 48);
    } else {
      rafId = requestAnimationFrame(frame);
    }
  };

  rafId = requestAnimationFrame(frame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    clearTimeout(timerId);
    window.removeEventListener('resize', onResize);
    auth.dispose();
    engine?.dispose();
    threeCore?.dispose();
  });
});
