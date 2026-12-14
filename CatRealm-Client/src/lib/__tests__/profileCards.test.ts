import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_PROFILE_CARDS,
  newCustomProfileCardId,
  normalizeProfileCards,
  resolveProfileCardLayout,
} from '../profileCards';

describe('profile cards', () => {
  it('normalizes like Central: unknown ids, duplicates and empty custom cards are dropped', () => {
    expect(normalizeProfileCards([
      { id: 'socials' },
      { id: 'socials' },
      { id: 'bogus' },
      { id: 'custom-abcd', title: ' Hi ', text: '' },
      { id: 'custom-empty', title: '', text: ' ' },
      { id: 'realm', backTitle: 'No text' },
    ])).toEqual([
      { id: 'socials' },
      { id: 'custom-abcd', title: 'Hi', text: null },
      { id: 'realm' },
    ]);
  });

  it('caps custom cards', () => {
    const cards = Array.from({ length: 6 }, (_, i) => ({ id: `custom-card${i}`, text: 'x' }));
    expect(normalizeProfileCards(cards)).toHaveLength(MAX_CUSTOM_PROFILE_CARDS);
  });

  it('keeps the stored order and appends built-ins the layout is missing', () => {
    expect(resolveProfileCardLayout([{ id: 'realm' }, { id: 'about', hidden: true }]).map((card) => card.id))
      .toEqual(['realm', 'about', 'activity', 'socials']);
    expect(resolveProfileCardLayout(null).map((card) => card.id))
      .toEqual(['about', 'activity', 'socials', 'realm']);
  });

  it('makes custom ids Central accepts', () => {
    const id = newCustomProfileCardId([]);
    expect(id).toMatch(/^custom-[a-z0-9]{4,16}$/);
  });
});
