// Screen styling for the Cat Lab three-screen profile. Mirrors Central's
// lib/profileScreens.js, which is the authority.

export const PROFILE_SCREEN_SLOTS = ['left', 'center', 'right'] as const;
export type ProfileScreenSlot = typeof PROFILE_SCREEN_SLOTS[number];

export const MAX_PROFILE_SCREEN_DIM = 90;
export const DEFAULT_PROFILE_SCREEN_DIM = 40;

export interface ProfileScreenStyle {
  surface?: string;
  frame?: string;
  /** A Central upload path under /uploads/profile-screens/. */
  image?: string;
  /** How much the surface color covers the image, 0–90 (%). */
  dim?: number;
}

export interface ProfileScreensConfig {
  accent?: string;
  left?: ProfileScreenStyle;
  center?: ProfileScreenStyle;
  right?: ProfileScreenStyle;
}

export const DEFAULT_PROFILE_SCREEN_COLORS = {
  accent: '#6c63ff',
  surface: '#0d0f1e',
  frame: '#05060b',
} as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SCREEN_IMAGE_PATH = /^\/uploads\/profile-screens\/[A-Za-z0-9_-]+-\d+\.(?:png|jpg|webp|gif|apng)$/;

function cleanColor(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : undefined;
}

function normalizeScreen(input: unknown): ProfileScreenStyle | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const data = input as Record<string, unknown>;
  const screen: ProfileScreenStyle = {};
  const surface = cleanColor(data.surface);
  const frame = cleanColor(data.frame);
  if (surface) screen.surface = surface;
  if (frame) screen.frame = frame;
  if (typeof data.image === 'string' && SCREEN_IMAGE_PATH.test(data.image)) {
    screen.image = data.image;
    const dim = Number(data.dim);
    screen.dim = Number.isFinite(dim)
      ? Math.min(MAX_PROFILE_SCREEN_DIM, Math.max(0, Math.round(dim)))
      : DEFAULT_PROFILE_SCREEN_DIM;
  }
  return Object.keys(screen).length > 0 ? screen : undefined;
}

/** Same rules as Central's sanitizer; null when nothing is customized. */
export function normalizeProfileScreens(input: unknown): ProfileScreensConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  const output: ProfileScreensConfig = {};
  const accent = cleanColor(data.accent);
  if (accent) output.accent = accent;
  for (const slot of PROFILE_SCREEN_SLOTS) {
    const screen = normalizeScreen(data[slot]);
    if (screen) output[slot] = screen;
  }
  return Object.keys(output).length > 0 ? output : null;
}

/** WCAG contrast ratio between two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The screens' text color; a surface below 4.5:1 against it is hard to read. */
export const PROFILE_SCREEN_TEXT = '#e8ebff';
