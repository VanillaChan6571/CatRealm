// Category header colours. Each theme defines six (--color-category-1..6 in
// index.css); a category uses the next one in order unless staff pinned a
// theme slot ('theme-3') or a custom colour ('#rrggbb'). Mirrors the realm's
// lib/categoryColor.js.

export const CATEGORY_COLOR_SLOTS = 6;

const THEME_SLOT = /^theme-([1-6])$/;
const HEX = /^#[0-9a-f]{6}$/i;

/** The CSS colour for a staff colour override, or null when there's none (or it's invalid). */
export function colorOverrideCss(override: string | null | undefined): string | null {
  if (!override) return null;
  const slot = THEME_SLOT.exec(override);
  if (slot) return `var(--color-category-${slot[1]})`;
  return HEX.test(override) ? override : null;
}

/** The CSS colour for a category: its override, or the theme colour for its position. */
export function categoryHeaderColor(override: string | null | undefined, index: number): string {
  if (override) {
    const slot = THEME_SLOT.exec(override);
    if (slot) return `var(--color-category-${slot[1]})`;
    if (HEX.test(override)) return override;
  }
  const n = ((index % CATEGORY_COLOR_SLOTS) + CATEGORY_COLOR_SLOTS) % CATEGORY_COLOR_SLOTS + 1;
  return `var(--color-category-${n})`;
}

// Fallback palettes for custom themes that don't define category colours.
const LIGHT_ON_DARK = ['#8fa8ff', '#f5a3c7', '#6fd6a8', '#ffc36b', '#c3b0ff', '#6fd3e6'];
const DARK_ON_LIGHT = ['#24318a', '#8c1a4c', '#0f5c3b', '#6e3a00', '#4a1f9e', '#0b5160'];

function luminance(hex: string): number | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const channels = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * Category colours for a custom theme: its own `category-N` entries where set,
 * otherwise a palette readable on its sidebar (dark text colours on a light one).
 */
export function customThemeCategoryColors(colors: Record<string, string>): Record<string, string> {
  const sidebar = luminance(colors['bg-sidebar'] ?? colors['bg-chat'] ?? '');
  const fallback = sidebar !== null && sidebar > 0.35 ? DARK_ON_LIGHT : LIGHT_ON_DARK;
  const out: Record<string, string> = {};
  for (let i = 1; i <= CATEGORY_COLOR_SLOTS; i++) {
    out[`category-${i}`] = colors[`category-${i}`] ?? fallback[i - 1];
  }
  return out;
}
