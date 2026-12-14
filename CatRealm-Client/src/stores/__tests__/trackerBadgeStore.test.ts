import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  auth: {
    user: { id: 'alice', accountType: 'central' } as { id: string; accountType: 'central' | 'local' } | null,
    token: 'central-alice' as string | null,
    serverUrl: null as string | null,
  },
  server: {
    activeServerUrl: 'realm-A' as string | null,
    servers: [{ url: 'realm-A', token: 'realm-alice-A' }, { url: 'realm-B', token: 'realm-alice-B' }],
  },
  pending: [] as Array<{
    url: string;
    token: string;
    path: string;
    resolve: (value: { data: Record<string, number> }) => void;
  }>,
}));

vi.mock('../authStore', () => ({ useAuthStore: { getState: () => state.auth } }));
vi.mock('../serverStore', () => ({ useServerStore: { getState: () => state.server } }));
vi.mock('../../lib/api', () => ({
  createApi: (url: string, token: string) => ({
    get: (path: string) => new Promise<{ data: Record<string, number> }>((resolve) => {
      state.pending.push({ url, token, path, resolve });
    }),
  }),
}));

import { useTrackerBadgeStore } from '../trackerBadgeStore';

const badges = () => useTrackerBadgeStore.getState();
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

describe('tracker badge scope and refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.auth = { user: { id: 'alice', accountType: 'central' }, token: 'central-alice', serverUrl: null };
    state.server.activeServerUrl = 'realm-A';
    state.server.servers = [{ url: 'realm-A', token: 'realm-alice-A' }, { url: 'realm-B', token: 'realm-alice-B' }];
    state.pending.length = 0;
    badges().refresh(null);
  });

  afterEach(() => {
    badges().refresh(null);
    vi.useRealTimers();
  });

  it('uses the intended realm token and discards a response from the previous realm', async () => {
    badges().refresh('realm-A');
    await vi.advanceTimersByTimeAsync(250);
    expect(state.pending[0]).toMatchObject({ url: 'realm-A', token: 'realm-alice-A', path: '/api/tracker/badge-counts' });

    state.server.activeServerUrl = 'realm-B';
    badges().refresh('realm-B');
    badges().refresh('realm-A'); // Late event from the old socket must be ignored.
    expect(badges()).toMatchObject({ realmUrl: 'realm-B', accountKey: 'central:alice', counts: {} });
    await vi.advanceTimersByTimeAsync(250);
    expect(state.pending).toHaveLength(2);
    expect(state.pending[1]).toMatchObject({ url: 'realm-B', token: 'realm-alice-B' });

    state.pending[0].resolve({ data: { tracker: 17 } });
    await settle();
    expect(badges().counts).toEqual({});
    state.pending[1].resolve({ data: { tracker: 2 } });
    await settle();
    expect(badges()).toMatchObject({ realmUrl: 'realm-B', accountKey: 'central:alice', counts: { tracker: 2 } });
  });

  it('clears old account counts on the same realm and rejects its in-flight response', async () => {
    badges().refresh('realm-A');
    await vi.advanceTimersByTimeAsync(250);
    state.auth.user = { id: 'bob', accountType: 'central' };
    state.auth.token = 'central-bob';
    state.server.servers[0].token = 'realm-bob-A';
    badges().refresh('realm-A');
    expect(badges()).toMatchObject({ realmUrl: 'realm-A', accountKey: 'central:bob', counts: {} });

    state.pending[0].resolve({ data: { tracker: 17 } });
    await settle();
    expect(badges().counts).toEqual({});
    await vi.advanceTimersByTimeAsync(250);
    expect(state.pending[1]).toMatchObject({ url: 'realm-A', token: 'realm-bob-A' });
    state.pending[1].resolve({ data: { tracker: 1 } });
    await settle();
    expect(badges().counts).toEqual({ tracker: 1 });
  });

  it('clears stale counts immediately on reconnect or permission change and coalesces fetches', async () => {
    badges().refresh('realm-A');
    await vi.advanceTimersByTimeAsync(250);
    state.pending[0].resolve({ data: { tracker: 4 } });
    await settle();
    expect(badges().counts).toEqual({ tracker: 4 });

    badges().refresh('realm-A', true);
    badges().refresh('realm-A', true);
    expect(badges().counts).toEqual({});
    await vi.advanceTimersByTimeAsync(250);
    expect(state.pending).toHaveLength(2);
    state.pending[1].resolve({ data: { tracker: 3 } });
    await settle();
    expect(badges().counts).toEqual({ tracker: 3 });
  });
});
