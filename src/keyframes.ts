export type Keyframe = readonly [number, number];

/**
 * Monotone cubic (Fritsch–Carlson) keyframe track with flat endpoint tangents.
 * Guarantees zero overshoot and smooth soft easing on both forward and reverse scroll.
 */
export class Track {
  private readonly ts: number[];
  private readonly vs: number[];
  private readonly ms: number[];

  constructor(keys: readonly Keyframe[]) {
    const sorted = [...keys].sort((a, b) => a[0] - b[0]);
    this.ts = sorted.map((k) => k[0]);
    this.vs = sorted.map((k) => k[1]);
    const n = sorted.length;
    this.ms = new Array<number>(n).fill(0);

    if (n <= 1) return;

    const d: number[] = new Array<number>(n - 1);
    for (let i = 0; i < n - 1; i++) {
      const dt = this.ts[i + 1] - this.ts[i];
      d[i] = dt > 1e-9 ? (this.vs[i + 1] - this.vs[i]) / dt : 0;
    }

    // Flat tangents at both ends
    this.ms[0] = 0;
    this.ms[n - 1] = 0;

    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) {
        this.ms[i] = 0;
      } else {
        this.ms[i] = 0.5 * (d[i - 1] + d[i]);
      }
    }

    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        this.ms[i] = 0;
        this.ms[i + 1] = 0;
      } else {
        const a = this.ms[i] / d[i];
        const b = this.ms[i + 1] / d[i];
        const s = Math.hypot(a, b);
        if (s > 3.0) {
          const factor = 3.0 / s;
          this.ms[i] = factor * a * d[i];
          this.ms[i + 1] = factor * b * d[i];
        }
      }
    }
  }

  eval(tau: number): number {
    const n = this.ts.length;
    if (n === 0) return 0;
    if (tau <= this.ts[0]) return this.vs[0];
    if (tau >= this.ts[n - 1]) return this.vs[n - 1];

    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ts[mid] <= tau) lo = mid;
      else hi = mid;
    }

    const h = this.ts[hi] - this.ts[lo];
    if (h <= 1e-9) return this.vs[lo];

    const u = (tau - this.ts[lo]) / h;
    const u2 = u * u;
    const u3 = u2 * u;

    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;

    return (
      h00 * this.vs[lo] +
      h10 * h * this.ms[lo] +
      h01 * this.vs[hi] +
      h11 * h * this.ms[hi]
    );
  }
}

const S_STOPS = [0, 2.5, 3.0, 10.5, 11.1, 18.0];
const TAU_STOPS = [3.2, 5.7, 7.0, 14.5, 15.7, 22.6];

export function scrollToTau(s: number): number {
  if (s <= S_STOPS[0]) return TAU_STOPS[0];
  const last = S_STOPS.length - 1;
  if (s >= S_STOPS[last]) return TAU_STOPS[last];
  for (let i = 0; i < last; i++) {
    if (s <= S_STOPS[i + 1]) {
      const t = (s - S_STOPS[i]) / (S_STOPS[i + 1] - S_STOPS[i]);
      return TAU_STOPS[i] + t * (TAU_STOPS[i + 1] - TAU_STOPS[i]);
    }
  }
  return TAU_STOPS[last];
}

export function tauToScrollFraction(tau: number): number {
  if (tau <= TAU_STOPS[0]) return 0;
  const last = TAU_STOPS.length - 1;
  if (tau >= TAU_STOPS[last]) return 1;
  for (let i = 0; i < last; i++) {
    if (tau <= TAU_STOPS[i + 1]) {
      const t = (tau - TAU_STOPS[i]) / (TAU_STOPS[i + 1] - TAU_STOPS[i]);
      const s = S_STOPS[i] + t * (S_STOPS[i + 1] - S_STOPS[i]);
      return s / 18.0;
    }
  }
  return 1;
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}
