const mockValues = new Map<string, string>();
const mockApi = { post: jest.fn(async () => ({ data: {} })) };
let mockToken = 'session-one';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(9), randomUUID: () => 'rotated-device' }));
jest.mock('@noble/curves/ed25519.js', () => ({ x25519: { getPublicKey: () => new Uint8Array(32).fill(8) } }));
jest.mock('@noble/post-quantum/ml-kem.js', () => ({ ml_kem1024: { keygen: () => ({ publicKey: new Uint8Array(1568).fill(7) }) } }));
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
    accountDeviceDmPqSeedKey: (user: string) => `pq:${user}`,
    accountDeviceNotificationPrivateKeyKey: (user: string) => `notification:${user}`,
    secureStorage: storage,
    sharedNotificationPreviewStorage: storage,
    StorageKeys: {
      deviceId: 'deviceId', deviceDmPrivateKey: 'dmPrivateKey', deviceDmPqSeed: 'pqSeed', deviceNotificationPrivateKey: 'notificationPrivateKey',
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
  expect(mockApi.post).toHaveBeenLastCalledWith('/api/devices/register', expect.objectContaining({ deviceId: 'device-a', dmAttachmentE2eeV1: true,
    dmPqPublicKey: expect.any(String) }));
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

  await expect(registerCurrentDevice()).resolves.toBe('device-b');
  const registeredCalls = mockApi.post.mock.calls.length;
  // A factor was just verified: retry the real POST even inside the TTL so
  // Central can attach a missing V3 key to the same trusted device.
  await expect(registerCurrentDevice({ force: true })).resolves.toBe('device-b');
  expect(mockApi.post).toHaveBeenCalledTimes(registeredCalls + 1);
  expect(mockValues.get('id:alice')).toBe('device-b');

  // If a normal registration is still in flight when the user finishes 2FA,
  // its old STEP_UP_REQUIRED response must not consume the forced retry.
  mockToken = 'session-five';
  let rejectPending!: (reason: unknown) => void;
  let signalStarted!: () => void;
  const postStarted = new Promise<void>((resolve) => { signalStarted = resolve; });
  mockApi.post.mockImplementationOnce(async () => {
    signalStarted();
    return await new Promise<{ data: Record<string, never> }>((_resolve, reject) => { rejectPending = reject; });
  });
  const beforePending = mockApi.post.mock.calls.length;
  const normalRegistration = registerCurrentDevice();
  const normalFailure = expect(normalRegistration).rejects.toMatchObject({ response: { data: { code: 'STEP_UP_REQUIRED' } } });
  await postStarted;
  const forcedRegistration = registerCurrentDevice({ force: true });
  rejectPending({ response: { status: 403, data: { code: 'STEP_UP_REQUIRED' } } });
  await normalFailure;
  await expect(forcedRegistration).resolves.toBe('device-b');
  expect(mockApi.post).toHaveBeenCalledTimes(beforePending + 2);
  expect(mockValues.get('id:alice')).toBe('device-b');
});

test('a new device ID does not inherit legacy encryption keys, while the original ID can migrate them', async () => {
  mockValues.clear();
  mockApi.post.mockClear();
  mockToken = 'new-device-session';
  mockValues.set('identityOwner', 'alice');
  mockValues.set('legacyDeviceId', 'old-device');
  mockValues.set('id:alice', 'new-device');
  const oldDmKey = Buffer.alloc(32, 1).toString('base64');
  const oldNotificationKey = Buffer.alloc(32, 2).toString('base64');
  mockValues.set('dmPrivateKey', oldDmKey);
  mockValues.set('notificationPrivateKey', oldNotificationKey);

  await expect(registerCurrentDevice()).resolves.toBe('new-device');
  expect(mockValues.get('dm:alice')).not.toBe(oldDmKey);
  expect(mockValues.get('notification:alice')).not.toBe(oldNotificationKey);

  // The same device ID can still adopt pre-account-scoped keys on migration.
  mockValues.delete('dm:alice');
  mockValues.delete('notification:alice');
  mockValues.set('legacyDeviceId', 'new-device');
  const migratableDmKey = Buffer.alloc(32, 3).toString('base64');
  const migratableNotificationKey = Buffer.alloc(32, 4).toString('base64');
  mockValues.set('dmPrivateKey', migratableDmKey);
  mockValues.set('notificationPrivateKey', migratableNotificationKey);
  mockToken = 'same-device-migration';

  await expect(registerCurrentDevice()).resolves.toBe('new-device');
  expect(mockValues.get('dm:alice')).toBe(migratableDmKey);
  expect(mockValues.get('notification:alice')).toBe(migratableNotificationKey);
});

test('an absent legacy marker is not invented from a replacement device ID', async () => {
  mockValues.clear();
  mockToken = 'replacement-without-marker';
  mockValues.set('identityOwner', 'alice');
  mockValues.set('id:alice', 'replacement-device');
  mockValues.set('deviceId', 'replacement-device');
  const oldDmKey = Buffer.alloc(32, 5).toString('base64');
  mockValues.set('dmPrivateKey', oldDmKey);

  await expect(registerCurrentDevice()).resolves.toBe('replacement-device');
  expect(mockValues.get('legacyDeviceId')).toBeUndefined();
  expect(mockValues.get('dm:alice')).not.toBe(oldDmKey);
});
