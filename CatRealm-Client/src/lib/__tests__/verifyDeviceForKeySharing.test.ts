import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ api: { post: vi.fn() }, hosted: vi.fn() }));
vi.mock('../authApi', () => ({ createAuthenticatedApi: () => mocks.api }));
vi.mock('../deviceIdentity', () => ({ getLocalDeviceId: () => 'bound-device' }));
vi.mock('../hostedDeviceProof', () => ({ completeHostedDeviceProof: mocks.hosted }));

import { verifyCurrentDeviceForKeySharing } from '../verifyDeviceForKeySharing';

beforeEach(() => vi.clearAllMocks());

it('uses the auth-origin proof for a web device whose passkey may have a different RP', async () => {
  const device = { id: 'bound-device' };
  mocks.hosted.mockResolvedValue(device);
  await expect(verifyCurrentDeviceForKeySharing()).resolves.toEqual(device);
  expect(mocks.hosted).toHaveBeenCalledWith(mocks.api, 'bound-device');
  expect(mocks.api.post).not.toHaveBeenCalled();
});
