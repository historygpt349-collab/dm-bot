const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789·+&';

export interface ScrambleTarget {
  el: HTMLElement;
  text: string;
  startSec: number;
  done: boolean;
}

export function createScrambleTarget(
  el: HTMLElement,
  startSec = 0,
): ScrambleTarget {
  const text = el.dataset.scramble ?? el.textContent ?? '';
  return { el, text, startSec, done: false };
}

/**
 * Updates a scramble target at `elapsed` seconds since its trigger started.
 * Resolves left-to-right at 0.028s per glyph; unresolved glyphs flicker at 45% opacity.
 */
export function tickScramble(
  target: ScrambleTarget,
  elapsed: number,
  immediate: boolean,
): void {
  const { el, text, startSec } = target;
  if (immediate) {
    if (!target.done) {
      el.textContent = text;
      target.done = true;
    }
    return;
  }

  const localT = elapsed - startSec;
  if (localT < 0) {
    el.innerHTML = '';
    target.done = false;
    return;
  }

  const perChar = 0.028;
  const resolvedCount = Math.floor(localT / perChar);

  if (resolvedCount >= text.length) {
    if (!target.done) {
      el.textContent = text;
      target.done = true;
    }
    return;
  }

  target.done = false;
  const resolved = text.slice(0, resolvedCount);
  let ghost = '';
  const lookahead = Math.min(text.length, resolvedCount + 4);
  for (let i = resolvedCount; i < lookahead; i++) {
    const ch = text[i];
    if (ch === ' ' || ch === '\n') {
      ghost += ch;
    } else {
      const idx =
        Math.abs(Math.floor(localT * 38 + i * 7.3)) % GLYPHS.length;
      ghost += GLYPHS[idx];
    }
  }

  // Escape HTML entities safely
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  el.innerHTML = `${esc(resolved)}<span class="scramble-ghost">${esc(ghost)}</span>`;
}
