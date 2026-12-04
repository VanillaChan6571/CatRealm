import { describe, expect, it } from 'vitest';
import { buildSafetyMessageMetadata } from '../safetyMetadata';

describe('encrypted message safety metadata', () => {
  it('reports a link without sending its address or private query string', () => {
    const metadata = buildSafetyMessageMetadata('See https://private.example/invite?token=very-secret-value');
    expect(metadata).toEqual({ version: 2, containsLinks: true });
    expect(JSON.stringify(metadata)).not.toContain('very-secret-value');
  });

  it('does not treat an expression token as a user link', () => {
    expect(buildSafetyMessageMetadata(':https://expressions.example:sticker:cat:')).toEqual({ version: 2, containsLinks: false });
  });
});
