// Card layout for the Cat Lab three-screen profile. Mirrors Central's
// lib/profileCards.js, which is the authority; this only normalizes what
// Central sends and builds the layout the profile shows.

export const BUILTIN_PROFILE_CARD_IDS = ['about', 'activity', 'socials', 'realm'] as const;
export type BuiltinProfileCardId = typeof BUILTIN_PROFILE_CARD_IDS[number];

export const MAX_PROFILE_CARDS = 8;
export const MAX_CUSTOM_PROFILE_CARDS = 4;
export const MAX_PROFILE_CARD_TITLE = 40;
export const MAX_PROFILE_CARD_TEXT = 280;

export interface ProfileCardConfig {
  /** A built-in id, or `custom-<4–16 lowercase letters/digits>`. */
  id: string;
  hidden?: boolean;
  /** Custom cards only. */
  title?: string | null;
  text?: string | null;
  /** Owner-written back face; without it the card keeps its default back. */
  backTitle?: string | null;
  backText?: string | null;
}

const CUSTOM_CARD_ID = /^custom-[a-z0-9]{4,16}$/;

export function isBuiltinProfileCardId(id: string): id is BuiltinProfileCardId {
  return (BUILTIN_PROFILE_CARD_IDS as readonly string[]).includes(id);
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim().slice(0, max);
  return cleaned || null;
}

/** Same rules as Central's sanitizer, so a save round-trips unchanged. */
export function normalizeProfileCards(input: unknown): ProfileCardConfig[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const cards: ProfileCardConfig[] = [];
  let customCount = 0;

  for (const raw of input) {
    if (cards.length >= MAX_PROFILE_CARDS) break;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const data = raw as Record<string, unknown>;
    const id = typeof data.id === 'string' ? data.id : '';
    const builtin = isBuiltinProfileCardId(id);
    if (!builtin && !CUSTOM_CARD_ID.test(id)) continue;
    if (seen.has(id)) continue;

    const card: ProfileCardConfig = { id };
    if (data.hidden === true) card.hidden = true;
    const backTitle = cleanText(data.backTitle, MAX_PROFILE_CARD_TITLE);
    const backText = cleanText(data.backText, MAX_PROFILE_CARD_TEXT);
    if (backText) {
      card.backText = backText;
      if (backTitle) card.backTitle = backTitle;
    }

    if (!builtin) {
      if (customCount >= MAX_CUSTOM_PROFILE_CARDS) continue;
      const title = cleanText(data.title, MAX_PROFILE_CARD_TITLE);
      const text = cleanText(data.text, MAX_PROFILE_CARD_TEXT);
      if (!title && !text) continue;
      card.title = title;
      card.text = text;
      customCount += 1;
    }

    seen.add(id);
    cards.push(card);
  }
  return cards;
}

/** Stored order first, then any built-in card the layout doesn't mention yet. */
export function resolveProfileCardLayout(cards: ProfileCardConfig[] | null | undefined): ProfileCardConfig[] {
  const layout = normalizeProfileCards(cards ?? []);
  const present = new Set(layout.map((card) => card.id));
  for (const id of BUILTIN_PROFILE_CARD_IDS) {
    if (!present.has(id)) layout.push({ id });
  }
  return layout;
}

export function newCustomProfileCardId(existing: ProfileCardConfig[]): string {
  const taken = new Set(existing.map((card) => card.id));
  for (;;) {
    const id = `custom-${Math.random().toString(36).slice(2, 10).padEnd(6, '0')}`;
    if (!taken.has(id)) return id;
  }
}
