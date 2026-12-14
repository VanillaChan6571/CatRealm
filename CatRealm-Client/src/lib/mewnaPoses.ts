// Which Mewna stands beside the Home screen: her usual outfit most of the
// year, and her winter wardrobe through December, with a sleepy pose late at
// night. Images live in public/mewna/mewna-<pose>.webp.

export const MEWNA_DEFAULT_POSE = 'default';
export const MEWNA_WINTER_SLEEP = 'winter-sleep';
export const MEWNA_WINTER_POSES = [
  'winter-stand', 'winter-wave', 'winter-cocoa', 'winter-present', 'winter-cheer', 'winter-heart',
  'winter-thinking', 'winter-point', 'winter-smug', 'winter-surprised', 'winter-yay',
] as const;

/** How often her December pose changes on its own. */
export const MEWNA_POSE_CHANGE_MS = 45_000;

export function isMewnaWinter(now: Date): boolean {
  return now.getMonth() === 11;
}

/**
 * Her pose at `now`. `step` counts pose changes (the timer, or a click on her);
 * the day of the month offsets it so each December day opens differently.
 */
export function mewnaPose(now: Date, step: number): string {
  if (!isMewnaWinter(now)) return MEWNA_DEFAULT_POSE;
  const hour = now.getHours();
  if (hour < 6) return MEWNA_WINTER_SLEEP;
  const count = MEWNA_WINTER_POSES.length;
  return MEWNA_WINTER_POSES[(((now.getDate() * 5 + step) % count) + count) % count];
}

/** Every image she might show, for preloading. */
export function mewnaPosesFor(now: Date): string[] {
  return isMewnaWinter(now) ? [...MEWNA_WINTER_POSES, MEWNA_WINTER_SLEEP] : [MEWNA_DEFAULT_POSE];
}

export function mewnaSrc(pose: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base}mewna/mewna-${pose}.webp`;
}
