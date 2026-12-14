jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/lib/api', () => ({
  createAuthenticatedApi: () => ({ get: (...args: unknown[]) => mockCentralGet(...args) }),
}));
jest.mock('axios', () => {
  const api = {
    get: (...args: unknown[]) => mockRealmGet(...args),
    put: (...args: unknown[]) => mockRealmPut(...args),
  };
  return { __esModule: true, default: api, ...api };
});

import { invalidateAccountSession } from '@/lib/accountSession';
import { forgetRealmContentPrefsSync, syncRealmNsfwPrefsFromCentral, verifyRealmNsfwPrefsFromCentral } from '../realmContentPrefs';

const REALM = 'https://realm.invalid';
const PATH = `${REALM}/api/profile/content-social-preferences`;
const centralPrefs = { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false };
const oldRealmPrefs = { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' };
const sessionToken = (sid: string, version = 1) => `header.${btoa(JSON.stringify({ sid, version }))}.signature`;

let mockAuth: {
  user: { id: string; accountType: string };
  token: string;
  syncKey: string;
};
const mockCentralGet = jest.fn();
const mockRealmGet = jest.fn();
const mockRealmPut = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  invalidateAccountSession();
  mockAuth = { user: { id: 'alice', accountType: 'central' }, token: sessionToken('alice-session'), syncKey: 'key-alice' };
  forgetRealmContentPrefsSync();
  mockCentralGet.mockResolvedValue({ data: centralPrefs });
  mockRealmGet.mockResolvedValue({ data: oldRealmPrefs });
  mockRealmPut.mockResolvedValue({ data: {} });
});

test('rechecks a Realm on every open, including after its preference drifts', async () => {
  mockRealmGet
    .mockResolvedValueOnce({ data: { ...centralPrefs, dmFilter: 'all' } })
    .mockResolvedValueOnce({ data: oldRealmPrefs });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);

  expect(mockRealmGet).toHaveBeenCalledTimes(2);
  expect(mockRealmPut).toHaveBeenCalledWith(
    PATH,
    { ...oldRealmPrefs, ...centralPrefs },
    { headers: { Authorization: 'Bearer realm-token', 'X-CatRealm-Client': 'mobile' }, timeout: 10_000 },
  );
});

test('uses a Central preference changed on another device at the next open', async () => {
  mockCentralGet
    .mockResolvedValueOnce({ data: centralPrefs })
    .mockResolvedValueOnce({ data: { ...centralPrefs, allowNsfw: false } });
  mockRealmGet.mockResolvedValue({ data: centralPrefs });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);

  expect(mockRealmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: false }), expect.anything());
});

test('retries a canceled Central read after the access token refreshes for the same session', async () => {
  mockCentralGet.mockReset()
    .mockImplementationOnce(async () => {
      mockAuth = { ...mockAuth, token: sessionToken('alice-session', 2) };
      throw new Error('Account changed');
    })
    .mockResolvedValueOnce({ data: centralPrefs });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);

  expect(mockCentralGet).toHaveBeenCalledTimes(2);
  expect(mockRealmPut).toHaveBeenCalledTimes(1);
});

test('continues a Realm read when only the Central access token refreshes', async () => {
  mockRealmGet.mockImplementationOnce(async () => {
    mockAuth = { ...mockAuth, token: sessionToken('alice-session', 2) };
    return { data: oldRealmPrefs };
  });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);
  expect(mockRealmPut).toHaveBeenCalledTimes(1);
});

test('does not write the old account preferences after an account switch', async () => {
  mockRealmGet.mockImplementationOnce(async () => {
    mockAuth = { user: { id: 'bob', accountType: 'central' }, token: 'central-bob', syncKey: 'key-bob' };
    return { data: oldRealmPrefs };
  });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  expect(mockRealmPut).not.toHaveBeenCalled();
});

test('does not write after signing into the same account again', async () => {
  mockRealmGet.mockImplementationOnce(async () => {
    mockAuth = { ...mockAuth, token: sessionToken('new-alice-session') };
    return { data: oldRealmPrefs };
  });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  expect(mockRealmPut).not.toHaveBeenCalled();
});

test('an older Central response cannot reverse a newer opt-out on the Realm', async () => {
  let releaseOld!: (value: { data: typeof centralPrefs }) => void;
  mockCentralGet.mockReset().mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
  mockRealmGet.mockResolvedValue({ data: { ...centralPrefs, dmFilter: 'all' } });

  const older = syncRealmNsfwPrefsFromCentral(REALM, 'realm-token');
  await Promise.resolve();
  forgetRealmContentPrefsSync({ ...centralPrefs, allowNsfw: false });
  const newer = syncRealmNsfwPrefsFromCentral(REALM, 'realm-token');
  releaseOld({ data: centralPrefs });

  await expect(older).resolves.toBe(false);
  await expect(newer).resolves.toBe(true);
  expect(mockRealmPut).toHaveBeenCalledTimes(1);
  expect(mockRealmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: false }), expect.anything());
});

test('reports a failed verification separately from an unchanged Realm preference', async () => {
  mockCentralGet.mockRejectedValueOnce(new Error('offline'));
  await expect(verifyRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBeNull();
  expect(mockCentralGet).toHaveBeenCalledWith('/api/profile/content-social-preferences', { timeout: 10_000 });
});
