import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  auth: {
    user: { id: 'alice', accountType: 'central' },
    token: 'alice-token',
    syncKey: 'alice-key',
    serverUrl: 'https://realm.example',
  },
  realmGet: vi.fn(),
}));
vi.mock('../authStore', () => ({ useAuthStore: { getState: () => h.auth } }));
vi.mock('../../lib/api', () => ({ createApi: () => ({ get: h.realmGet }) }));
vi.mock('../../lib/authApi', () => ({ createAuthenticatedApi: () => ({ get: h.realmGet }) }));

import { useContentSocialStore } from '../contentSocialStore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  useContentSocialStore.setState({ allowNsfw: true, loaded: false });
});

it('keeps the newest Realm preference response when an older read finishes last', async () => {
  const oldRead = deferred<{ data: { allowNsfw: boolean } }>();
  const newRead = deferred<{ data: { allowNsfw: boolean } }>();
  h.realmGet.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);

  const oldLoad = useContentSocialStore.getState().loadPrefs();
  const newLoad = useContentSocialStore.getState().loadPrefs();
  newRead.resolve({ data: { allowNsfw: true } });
  await newLoad;
  oldRead.resolve({ data: { allowNsfw: false } });
  await oldLoad;

  expect(useContentSocialStore.getState().allowNsfw).toBe(true);
});

it('does not let a pending read undo a newly saved preference', async () => {
  const oldRead = deferred<{ data: { allowNsfw: boolean } }>();
  h.realmGet.mockReturnValueOnce(oldRead.promise);

  const loading = useContentSocialStore.getState().loadPrefs();
  useContentSocialStore.getState().setPrefs({ allowNsfw: true });
  oldRead.resolve({ data: { allowNsfw: false } });
  await loading;

  expect(useContentSocialStore.getState().allowNsfw).toBe(true);
});
