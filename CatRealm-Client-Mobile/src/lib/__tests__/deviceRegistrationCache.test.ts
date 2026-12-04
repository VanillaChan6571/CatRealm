const mockValues = new Map<string, string>();
const mockApi = { post: jest.fn(async () => ({ data: {} })) };
let mockToken = 'session-one';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(9), randomUUID: () => 'rotated-device' }));
jest.mock('@noble/curves/ed25519.js', () => ({ x25519: { getPublicKey: () => new Uint8Array(32).fill(8) } }));
jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => mockApi }));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'alice' }, token: mockToken }) } }));
jest.mock('@/stores/savedAccountsStore', () => ({ useSavedAccountsStore: { getState: () => ({ accounts: [] }) } }));
jest.mock('@/lib/dmSecretStorage', () => ({ clearConversationSecretsForAccount: jest.fn() }));
jest.mock('@/lib/storage', () => {
  const storage = {
    get: async (key: string) => mockValues.get(key) ?? null,
    set: async (key: string, value: string) => { mockValues.set(key, value); },
  };
  return {
    accountDeviceIdKey: (user: string) => `id:${user}`,
    accountDeviceDmPrivateKeyKey: (user: string) => `dm:${user}`,
    accountDeviceNotificationPrivateKeyKey: (user: string) => `notification:${user}`,
    secureStorage: storage,
    sharedNotificationPreviewStorage: storage,
    StorageKeys: {
      deviceId: 'deviceId', deviceDmPrivateKey: 'dmPrivateKey', deviceNotificationPrivateKey: 'notificationPrivateKey',
      deviceIdentityOwner: 'identityOwner', deviceIdentityLegacyDeviceId: 'legacyDeviceId',
    },
  };
});

import { registerCurrentDevice } from '../deviceIdentity';

test('registration cache is scoped to both the current device ID and login session', async () => {
  mockValues.set('id:alice', 'device-a');
  mockValues.set('dm:alice', Buffer.alloc(32, 1).toString('base64'));
  mockValues.set('notification:alice', Buffer.alloc(32, 2).toString('base64'));

  await expect(registerCurrentDevice()).resolves.toBe('device-a');
  expect(mockApi.post).toHaveBeenCalledTimes(1);
  expect(mockApi.post).toHaveBeenLastCalledWith('/api/devices/register', expect.objectContaining({ deviceId: 'device-a', dmAttachmentE2eeV1: true }));
  await expect(registerCurrentDevice()).resolves.toBe('device-a');
  expect(mockApi.post).toHaveBeenCalledTimes(1);

  // A same-session device rotation must register the new ID before DM key use.
  mockValues.set('id:alice', 'device-b');
  await expect(registerCurrentDevice()).resolves.toBe('device-b');
  expect(mockApi.post).toHaveBeenCalledTimes(2);
  expect(mockApi.post).toHaveBeenLastCalledWith('/api/devices/register', expect.objectContaining({ deviceId: 'device-b' }));

  // A same-account logout/relogin also requires fresh registration even if
  // SecureStore kept the same device ID and the old TTL has not expired.
  mockToken = 'session-two';
  await expect(registerCurrentDevice()).resolves.toBe('device-b');
  expect(mockApi.post).toHaveBeenCalledTimes(3);

  // A stale conflict from the previous login must never rotate the new
  // session's device key or consume its identity.
  mockToken = 'session-three';
  mockApi.post.mockImplementationOnce(async () => {
    mockToken = 'session-four';
    throw { response: { status: 409, data: { error: 'Device id already registered' } } };
  });
  await expect(registerCurrentDevice()).rejects.toThrow('Account changed during device registration');
  expect(mockValues.get('id:alice')).toBe('device-b');
});
