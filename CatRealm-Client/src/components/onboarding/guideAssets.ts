import { useEffect, useState } from 'react';

export const CHIBI_POSES = ['smug', 'thinking', 'present', 'cheer', 'point', 'fingerguns', 'sign', 'peek'] as const;
export type ChibiPose = typeof CHIBI_POSES[number];

/** Width the guide takes beside the tour card, including its gap. */
export const GUIDE_WIDTH = 128;
const TYPE_MS = 18;

export function chibiSrc(pose: ChibiPose) {
  const base = import.meta.env.BASE_URL || '/';
  return `${base}tour/chibi-${pose}.webp`;
}

/** Load every pose up front so switching steps never shows a blank frame. */
export function preloadChibiPoses() {
  for (const pose of CHIBI_POSES) {
    const img = new Image();
    img.src = chibiSrc(pose);
  }
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Reveals `text` a few characters at a time, as if spoken. Restarts when `key`
 * changes; shows everything at once with reduced motion.
 */
export function useTypewriter(text: string, key: string) {
  const reduce = prefersReducedMotion();
  const [typedKey, setTypedKey] = useState(key);
  const [shown, setShown] = useState(reduce ? text.length : 0);
  if (key !== typedKey) {
    setTypedKey(key);
    setShown(reduce ? text.length : 0);
  }

  const done = shown >= text.length;
  useEffect(() => {
    if (done) return;
    const timer = window.setInterval(() => {
      setShown((count) => Math.min(text.length, count + 1));
    }, TYPE_MS);
    return () => window.clearInterval(timer);
  }, [done, text]);

  return { visible: text.slice(0, shown), done, finish: () => setShown(text.length) };
}
