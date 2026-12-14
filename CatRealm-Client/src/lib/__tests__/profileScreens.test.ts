import { describe, expect, it } from 'vitest';
import { contrastRatio, normalizeProfileScreens } from '../profileScreens';

const IMAGE = '/uploads/profile-screens/user_1-1765000000000.webp';

describe('profile screens', () => {
  it('normalizes like Central', () => {
    expect(normalizeProfileScreens({
      accent: '#7C5CFF',
      left: { surface: '#0D0F1E', frame: 'blue' },
      center: { image: IMAGE, dim: 120 },
      right: { image: 'https://tracker.example/a.png' },
    })).toEqual({
      accent: '#7c5cff',
      left: { surface: '#0d0f1e' },
      center: { image: IMAGE, dim: 90 },
    });
    expect(normalizeProfileScreens({ left: {} })).toBeNull();
  });

  it('measures contrast for the readability warning', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#0d0f1e', '#e8ebff')).toBeGreaterThan(4.5);
    expect(contrastRatio('#f5f5f5', '#e8ebff')).toBeLessThan(4.5);
  });
});
