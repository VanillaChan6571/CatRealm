// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { loadConfigFromFile } from 'vite';

const originalBuildChannel = process.env.BUILD_CHANNEL;

afterEach(() => {
  if (originalBuildChannel === undefined) delete process.env.BUILD_CHANNEL;
  else process.env.BUILD_CHANNEL = originalBuildChannel;
});

describe('V3 release build configuration', () => {
  it.each([
    ['stable desktop', 'latest'],
    ['web', undefined],
    ['dev desktop', 'dev'],
  ])('enables V3 initiation in %s builds', async (_name, channel) => {
    if (channel === undefined) delete process.env.BUILD_CHANNEL;
    else process.env.BUILD_CHANNEL = channel;

    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' }, resolve(process.cwd(), 'vite.config.ts'), process.cwd(),
    );
    expect(loaded?.config.define?.__CATREALM_DM_V3_INITIATION_ENABLED__).toBe('true');
  });
});
