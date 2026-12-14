import { describe, expect, it } from 'vitest';
import { isTwitchChannelUrl, parseYouTubeChannelUrl } from '../socialLinks';

describe('social links', () => {
  it('canonicalizes the YouTube channel URL forms and rejects others', () => {
    expect(parseYouTubeChannelUrl('https://m.youtube.com/@mochi')).toEqual({ label: '@mochi', canonicalUrl: 'https://www.youtube.com/@mochi' });
    expect(parseYouTubeChannelUrl('https://youtube.com/channel/UC123')).toEqual({ label: null, canonicalUrl: 'https://www.youtube.com/channel/UC123' });
    expect(parseYouTubeChannelUrl('https://youtube.com/c/CatRealm')?.canonicalUrl).toBe('https://www.youtube.com/c/CatRealm');
    expect(parseYouTubeChannelUrl('https://youtube.com/watch?v=abc')).toBeNull();
    expect(parseYouTubeChannelUrl('https://evil.example/@mochi')).toBeNull();
    expect(parseYouTubeChannelUrl('javascript:alert(1)')).toBeNull();
  });

  it('accepts only Twitch channel URLs', () => {
    expect(isTwitchChannelUrl('https://www.twitch.tv/mochi')).toBe(true);
    expect(isTwitchChannelUrl('https://twitch.tv/')).toBe(false);
    expect(isTwitchChannelUrl('https://twitch.tv.evil.example/mochi')).toBe(false);
  });
});
