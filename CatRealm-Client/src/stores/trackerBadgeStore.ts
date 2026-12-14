import { create } from 'zustand';
import { createApi } from '../lib/api';
import { useAuthStore } from './authStore';
import { useServerStore } from './serverStore';

/** Counts for the active account and realm's Tracker channels. */
type TrackerBadgeState = {
  realmUrl: string | null;
  accountKey: string | null;
  counts: Record<string, number>;
  refresh: (realmUrl: string | null, clear?: boolean) => void;
};

type BadgeContext = { realmUrl: string; accountKey: string; token: string };

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let requestSequence = 0;

function activeRealmUrl() {
  const auth = useAuthStore.getState();
  return auth.user?.accountType === 'central'
    ? useServerStore.getState().activeServerUrl
    : auth.serverUrl;
}

function badgeContext(realmUrl: string): BadgeContext | null {
  const auth = useAuthStore.getState();
  if (!auth.user || !auth.token || activeRealmUrl() !== realmUrl) return null;
  const accountKey = `${auth.user.accountType}:${auth.user.id}`;
  if (auth.user.accountType === 'central') {
    const entry = useServerStore.getState().servers.find((server) => server.url === realmUrl);
    return entry?.token ? { realmUrl, accountKey, token: entry.token } : null;
  }
  return { realmUrl, accountKey, token: auth.token };
}

function isCurrentContext(context: BadgeContext) {
  const current = badgeContext(context.realmUrl);
  return current?.accountKey === context.accountKey && current.token === context.token;
}

export const useTrackerBadgeStore = create<TrackerBadgeState>((set, get) => ({
  realmUrl: null,
  accountKey: null,
  counts: {},
  refresh: (realmUrl, clear = false) => {
    // An event from a socket being torn down must not replace the active realm's counts.
    if (realmUrl && activeRealmUrl() !== realmUrl) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    const request = ++requestSequence;
    const context = realmUrl ? badgeContext(realmUrl) : null;
    if (!context) {
      set({ realmUrl: null, accountKey: null, counts: {} });
      return;
    }

    const previous = get();
    if (clear || previous.realmUrl !== realmUrl || previous.accountKey !== context.accountKey) {
      set({ realmUrl, accountKey: context.accountKey, counts: {} });
    }
    // Several issue events often arrive together; fetch once after they settle.
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (request !== requestSequence || !isCurrentContext(context)) return;
      createApi(context.realmUrl, context.token).get<Record<string, number>>('/api/tracker/badge-counts')
        .then((res) => {
          if (request !== requestSequence || !isCurrentContext(context)) return;
          const counts = res.data && typeof res.data === 'object' ? res.data : {};
          set({ realmUrl, accountKey: context.accountKey, counts });
        })
        .catch(() => {
          // Older realms have no badge endpoint: show no badges.
          if (request === requestSequence && isCurrentContext(context)) {
            set({ realmUrl, accountKey: context.accountKey, counts: {} });
          }
        });
    }, 250);
  },
}));
