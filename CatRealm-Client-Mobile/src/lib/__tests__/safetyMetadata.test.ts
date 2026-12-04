import { buildSafetyMessageMetadata } from '../safetyMetadata';

test('DM safety metadata never includes the URL or its private query string', () => {
  const metadata = buildSafetyMessageMetadata('See https://private.example/invite?token=very-secret-value');
  expect(metadata).toEqual({ version: 2, containsLinks: true });
  expect(JSON.stringify(metadata)).not.toContain('very-secret-value');
});

test('expression tokens are not reported as user links', () => {
  expect(buildSafetyMessageMetadata(':https://expressions.example:sticker:cat:')).toEqual({ version: 2, containsLinks: false });
});
