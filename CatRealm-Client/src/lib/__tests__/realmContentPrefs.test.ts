import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  auth: { user: { id: 'alice', accountType: 'central' } as { id: string; accountType: string } | null, token: 'alice-token', syncKey: 'alice-sync-key' },
  centralGet: vi.fn(),
  realmGet: vi.fn(),
  realmPut: vi.fn(),
}));
vi.mock('../../stores/authStore', () => ({ useAuthStore: { getState: () => h.auth } }));
vi.mock('../authApi', () => ({ createAuthenticatedApi: () => ({ get: h.centralGet }) }));
vi.mock('axios', () => ({ default: { get: h.realmGet, put: h.realmPut } }));

import { forgetRealmContentPrefsSync, syncRealmNsfwPrefsFromCentral } from '../realmContentPrefs';

const REALM = 'https://realm.example';
const PATH = `${REALM}/api/profile/content-social-preferences`;
const centralOn = { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'none' };
const tokenForSession = (sid: string, version = 1) => `header.${btoa(JSON.stringify({ sid, version }))}.signature`;

beforeEach(() => {
  vi.clearAllMocks();
  h.auth = { user: { id: 'alice', accountType: 'central' }, token: tokenForSession('alice-session'), syncKey: 'alice-sync-key' };
  forgetRealmContentPrefsSync();
  h.centralGet.mockResolvedValue({ data: centralOn });
  h.realmGet.mockResolvedValue({ data: { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' } });
  h.realmPut.mockResolvedValue({ data: {} });
});

it('copies only the NSFW values to a Realm holding an old setting', async () => {
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);
  expect(h.realmPut).toHaveBeenCalledWith(
    PATH,
    { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' },
    { headers: { Authorization: 'Bearer realm-token' }, timeout: 10_000 },
  );
});

it('checks the Realm again on a later open and restores preferences changed elsewhere', async () => {
  h.realmGet
    .mockResolvedValueOnce({ data: { ...centralOn, dmFilter: 'all' } })
    .mockResolvedValueOnce({ data: { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' } });
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);
  expect(h.centralGet).toHaveBeenCalledTimes(2);
  expect(h.realmGet).toHaveBeenCalledTimes(2);
  expect(h.realmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: true }), expect.anything());
});

it('uses a Central preference changed on another device at the next open', async () => {
  h.centralGet
    .mockResolvedValueOnce({ data: centralOn })
    .mockResolvedValueOnce({ data: { ...centralOn, allowNsfw: false } });
  h.realmGet.mockResolvedValue({ data: centralOn });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);

  expect(h.realmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: false }), expect.anything());
});

it('uses the just-saved Central preference on the next open', async () => {
  forgetRealmContentPrefsSync({ ...centralOn, allowNsfw: false });
  h.realmGet.mockResolvedValue({ data: centralOn });
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);
  expect(h.centralGet).not.toHaveBeenCalled();
  expect(h.realmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: false }), expect.anything());
});

it('continues syncing after Central refreshes the token for the same session during GET', async () => {
  h.centralGet.mockImplementation(async () => {
    h.auth = { ...h.auth, token: tokenForSession('alice-session', 2) };
    return { data: centralOn };
  });

  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(true);
  expect(h.realmGet).toHaveBeenCalledWith(PATH, expect.anything());
  expect(h.realmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: true }), expect.anything());
});

it('does not sync after the account or Central session changes during GET', async () => {
  h.centralGet.mockImplementationOnce(async () => {
    h.auth = { user: { id: 'bob', accountType: 'central' }, token: tokenForSession('bob-session'), syncKey: 'bob-sync-key' };
    return { data: centralOn };
  });
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);

  h.auth = { user: { id: 'alice', accountType: 'central' }, token: tokenForSession('alice-session'), syncKey: 'alice-sync-key' };
  h.centralGet.mockImplementationOnce(async () => {
    h.auth = { ...h.auth, token: tokenForSession('new-alice-session') };
    return { data: centralOn };
  });
  forgetRealmContentPrefsSync();
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  expect(h.realmGet).not.toHaveBeenCalled();
  expect(h.realmPut).not.toHaveBeenCalled();
});

it('leaves local accounts and unreachable Realms alone', async () => {
  h.auth = { user: { id: 'local', accountType: 'local' }, token: 'local-token', syncKey: 'local-sync-key' };
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  expect(h.centralGet).not.toHaveBeenCalled();

  h.auth = { user: { id: 'alice', accountType: 'central' }, token: tokenForSession('alice-session'), syncKey: 'alice-sync-key' };
  h.realmGet.mockRejectedValueOnce(new Error('offline'));
  await expect(syncRealmNsfwPrefsFromCentral(REALM, 'realm-token')).resolves.toBe(false);
  expect(h.realmPut).not.toHaveBeenCalled();
});

it('does not let an older Central response overwrite a later opt-out', async () => {
  let releaseOld!: (value: { data: typeof centralOn }) => void;
  h.centralGet.mockReset().mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
  h.realmGet.mockResolvedValue({ data: centralOn });

  const older = syncRealmNsfwPrefsFromCentral(REALM, 'realm-token');
  await Promise.resolve();
  forgetRealmContentPrefsSync({ ...centralOn, allowNsfw: false });
  const newer = syncRealmNsfwPrefsFromCentral(REALM, 'realm-token');
  releaseOld({ data: centralOn });

  await expect(older).resolves.toBe(false);
  await expect(newer).resolves.toBe(true);
  expect(h.realmPut).toHaveBeenCalledTimes(1);
  expect(h.realmPut).toHaveBeenCalledWith(PATH, expect.objectContaining({ allowNsfw: false }), expect.anything());
});
