jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://auth.example.test' }));
jest.mock('@/stores/authStore', () => ({ useAuthStore: jest.fn() }));
jest.mock('@/stores/serverStore', () => ({ useServerStore: jest.fn() }));

import { expressionCacheMap, loadExpressionLookup, resolveExpressionAsset } from '../expressionCache';

const fetchSpy = jest.fn();

beforeEach(() => {
  expressionCacheMap.clear();
  fetchSpy.mockReset();
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});

test('renamed Realm emotes resolve old message tokens without appearing twice in pickers', async () => {
  const origin = 'https://renamed-realm.example.test';
  const emoteUrl = `${origin}/ugc/expressions/emotes/cat-1.png`;
  const stickerUrl = `${origin}/ugc/expressions/stickers/wave-2.png`;
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({
      emotes: [{ name: 'new_cat', aliases: ['old_cat'], absolute_url: emoteUrl }],
      'anim-emotes': [],
      stickers: [{ name: 'new_wave', aliases: ['old_wave'], absolute_url: stickerUrl }],
      'anim-stickers': [],
    }),
  });

  const lookup = await loadExpressionLookup(origin);
  expect([...lookup!.values()].map((entry) => entry.name)).toEqual(['new_cat', 'new_wave']);
  expect(resolveExpressionAsset('old_cat', 'emote', origin, null)).toEqual({ url: emoteUrl, kind: 'emote' });
  expect(resolveExpressionAsset('new_cat', 'emote', origin, null)).toEqual({ url: emoteUrl, kind: 'emote' });
  expect(resolveExpressionAsset('old_wave', 'sticker', origin, null)).toEqual({ url: stickerUrl, kind: 'sticker' });
  expect(resolveExpressionAsset('new_wave', 'sticker', origin, null)).toEqual({ url: stickerUrl, kind: 'sticker' });
});

test('a canonical name wins if an older manifest has a colliding alias', async () => {
  const origin = 'https://legacy-collision.example.test';
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({
      emotes: [
        { name: 'new_cat', aliases: ['old_cat'], absolute_url: `${origin}/new.png` },
        { name: 'old_cat', absolute_url: `${origin}/canonical.png` },
      ],
      'anim-emotes': [], stickers: [], 'anim-stickers': [],
    }),
  });

  await loadExpressionLookup(origin);
  expect(resolveExpressionAsset('old_cat', 'emote', origin, null))
    .toEqual({ url: `${origin}/canonical.png`, kind: 'emote' });
});
