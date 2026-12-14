import { describe, expect, it } from 'vitest';
import { MEWNA_WINTER_POSES, mewnaPose, mewnaPosesFor } from '../mewnaPoses';

describe('mewnaPose', () => {
  it('wears her usual outfit outside December', () => {
    expect(mewnaPose(new Date(2026, 10, 30, 14), 3)).toBe('default');
    expect(mewnaPose(new Date(2027, 0, 1, 14), 0)).toBe('default');
    expect(mewnaPosesFor(new Date(2026, 6, 4))).toEqual(['default']);
  });

  it('cycles winter poses through December days and sleeps late at night', () => {
    const afternoon = new Date(2026, 11, 13, 15);
    const seen = new Set(Array.from({ length: MEWNA_WINTER_POSES.length }, (_, step) => mewnaPose(afternoon, step)));
    expect(seen.size).toBe(MEWNA_WINTER_POSES.length);
    expect(mewnaPose(new Date(2026, 11, 13, 2), 0)).toBe('winter-sleep');
    expect(mewnaPose(new Date(2026, 11, 13, 6), 0)).not.toBe('winter-sleep');
    // Each day opens on a different pose.
    expect(mewnaPose(new Date(2026, 11, 1, 12), 0)).not.toBe(mewnaPose(new Date(2026, 11, 2, 12), 0));
  });
});
