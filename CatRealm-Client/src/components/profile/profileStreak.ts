/** Online-streak tiers shared by the profile editor and profile views. */
export type StreakAnimationTier = 'static' | 'subtle' | 'enhanced' | 'elemental' | 'prestige';

export type StreakVisual = {
  minDays: number;
  label: string;
  shape: string;
  accent: string;
  tier: StreakAnimationTier;
  motif: 'head' | 'paw' | 'tail' | 'claw' | 'crystal' | 'cosmic' | 'element';
  clipPath?: string;
  radius?: string;
};

export const STREAK_VISUALS: StreakVisual[] = [
  { minDays: 0, label: 'Kitten Coin', shape: 'Cat Coin', accent: 'from-slate-400 to-cyan-500', tier: 'static', motif: 'head', radius: '9999px' },
  { minDays: 4, label: 'Neko Hex', shape: 'Eared Hex', accent: 'from-cyan-300 to-blue-500', tier: 'static', motif: 'head', clipPath: 'polygon(18% 20%, 34% 4%, 45% 18%, 55% 18%, 66% 4%, 82% 20%, 96% 54%, 74% 94%, 26% 94%, 4% 54%)' },
  { minDays: 7, label: 'Guardian Cat', shape: 'Eared Shield', accent: 'from-blue-300 to-violet-600', tier: 'static', motif: 'head', clipPath: 'polygon(18% 18%, 34% 0, 48% 18%, 52% 18%, 66% 0, 82% 18%, 88% 66%, 50% 100%, 12% 66%)' },
  { minDays: 14, label: 'Cat Tome', shape: 'Tome', accent: 'from-violet-300 to-fuchsia-600', tier: 'static', motif: 'tail', radius: '8px' },
  { minDays: 21, label: 'Tail Crest', shape: 'Tail Chevron', accent: 'from-fuchsia-300 to-pink-600', tier: 'static', motif: 'tail', clipPath: 'polygon(50% 0, 100% 36%, 82% 100%, 50% 72%, 18% 100%, 0 36%)' },
  { minDays: 30, label: 'Moon Kit', shape: 'Moon Cat', accent: 'from-pink-300 to-rose-600', tier: 'subtle', motif: 'head', radius: '9999px' },
  { minDays: 45, label: 'Scratch Mark', shape: 'Claw Angle', accent: 'from-rose-300 to-orange-500', tier: 'subtle', motif: 'claw', clipPath: 'polygon(12% 18%, 100% 0, 84% 82%, 0 100%)' },
  { minDays: 60, label: 'Tail Banner', shape: 'Tail Flag', accent: 'from-orange-300 to-amber-500', tier: 'subtle', motif: 'tail', clipPath: 'polygon(10% 0, 90% 10%, 76% 48%, 92% 90%, 10% 100%)' },
  { minDays: 90, label: 'Winged Neko', shape: 'Winged Cat', accent: 'from-amber-200 to-yellow-500', tier: 'subtle', motif: 'head', clipPath: 'polygon(50% 0, 98% 22%, 72% 50%, 98% 78%, 50% 100%, 2% 78%, 28% 50%, 2% 22%)' },
  { minDays: 120, label: 'Claw Star', shape: 'Claw Star', accent: 'from-yellow-200 to-lime-500', tier: 'enhanced', motif: 'claw', clipPath: 'polygon(50% 0, 72% 30%, 100% 30%, 78% 52%, 92% 100%, 50% 74%, 8% 100%, 22% 52%, 0 30%, 28% 30%)' },
  { minDays: 180, label: 'Crystal Paw', shape: 'Crystal Paw', accent: 'from-lime-200 to-emerald-500', tier: 'enhanced', motif: 'crystal', clipPath: 'polygon(50% 0, 88% 22%, 74% 100%, 50% 78%, 26% 100%, 12% 22%)' },
  { minDays: 240, label: 'Cosmic Cat', shape: 'Cosmic Cat', accent: 'from-emerald-200 to-cyan-500', tier: 'elemental', motif: 'cosmic', radius: '9999px' },
  { minDays: 300, label: 'Tide Paw', shape: 'Water Paw', accent: 'from-cyan-200 to-sky-600', tier: 'elemental', motif: 'paw', clipPath: 'polygon(50% 0, 84% 44%, 74% 86%, 50% 100%, 26% 86%, 16% 44%)' },
  { minDays: 365, label: 'Flame Cat', shape: 'Fire Cat', accent: 'from-orange-200 to-red-600', tier: 'prestige', motif: 'element', clipPath: 'polygon(50% 0, 68% 28%, 88% 20%, 78% 54%, 94% 72%, 62% 76%, 50% 100%, 38% 76%, 6% 72%, 22% 54%, 12% 20%, 32% 28%)' },
  { minDays: 450, label: 'Forest Paw', shape: 'Earth Paw', accent: 'from-green-200 to-emerald-700', tier: 'prestige', motif: 'paw', clipPath: 'polygon(50% 0, 95% 25%, 95% 75%, 50% 100%, 5% 75%, 5% 25%)' },
  { minDays: 545, label: 'Sky Whisker', shape: 'Air Whisker', accent: 'from-sky-200 to-indigo-500', tier: 'prestige', motif: 'head', clipPath: 'polygon(50% 0, 96% 50%, 50% 100%, 4% 50%)' },
  { minDays: 630, label: 'Geo Neko', shape: 'Geo Cat', accent: 'from-indigo-200 to-purple-600', tier: 'prestige', motif: 'crystal', clipPath: 'polygon(50% 0, 66% 28%, 100% 35%, 76% 60%, 82% 100%, 50% 82%, 18% 100%, 24% 60%, 0 35%, 34% 28%)' },
  { minDays: 730, label: 'Mandala Paw', shape: 'Mandala Paw', accent: 'from-purple-200 to-pink-600', tier: 'prestige', motif: 'paw', radius: '9999px' },
  { minDays: 900, label: 'Astral Neko', shape: 'Astral Cat', accent: 'from-indigo-200 via-violet-500 to-cyan-300', tier: 'prestige', motif: 'cosmic', clipPath: 'polygon(50% 0, 62% 24%, 88% 12%, 76% 38%, 100% 50%, 76% 62%, 88% 88%, 62% 76%, 50% 100%, 38% 76%, 12% 88%, 24% 62%, 0 50%, 24% 38%, 12% 12%, 38% 24%)' },
];

export function getStreakVisual(days: number) {
  const normalizedDays = Math.max(0, Math.floor(days));
  return [...STREAK_VISUALS].reverse().find((visual) => normalizedDays >= visual.minDays) ?? STREAK_VISUALS[0];
}

export function getNextStreakVisual(days: number): StreakVisual | null {
  const normalizedDays = Math.max(0, Math.floor(days));
  return STREAK_VISUALS.find((visual) => visual.minDays > normalizedDays) ?? null;
}
