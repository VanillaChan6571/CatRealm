import { create } from 'zustand';
import { createApi, createAuthenticatedApi } from '@/lib/api';
import { useServerStore } from '@/stores/serverStore';
import { captureAccountSession } from '@/lib/accountSession';
import { forgetRealmContentPrefsSync } from '@/lib/realmContentPrefs';
import type { Channel } from '@/types';

type NsfwPrefs = {
  allowNsfw: boolean;
  nsfwLewds: boolean;
  nsfwBlood: boolean;
  nsfwGore: boolean;
};

// The server stores DM/friend-request/domain prefs in the same record and PUT
// replaces it wholesale, so the full server object is kept and merged on save.
type PrefsResponse = Partial<NsfwPrefs> & Record<string, unknown>;

interface ContentSocialState extends NsfwPrefs {
  serverPrefs: PrefsResponse;
  loaded: boolean;
  loadPrefs: () => Promise<void>;
  savePrefs: (patch: Partial<NsfwPrefs>) => Promise<void>;
  reset: () => void;
}

const pickNsfw = (s: NsfwPrefs): NsfwPrefs => ({
  allowNsfw: s.allowNsfw,
  nsfwLewds: s.nsfwLewds,
  nsfwBlood: s.nsfwBlood,
  nsfwGore: s.nsfwGore,
});

let prefsRequestSeq = 0;
const emptyPrefs = () => ({
  allowNsfw: false,
  nsfwLewds: false,
  nsfwBlood: false,
  nsfwGore: false,
  serverPrefs: {},
  loaded: false,
});

export const useContentSocialStore = create<ContentSocialState>((set, get) => ({
  ...emptyPrefs(),

  reset: () => {
    prefsRequestSeq += 1;
    set(emptyPrefs());
  },

  loadPrefs: async () => {
    const session = captureAccountSession();
    const request = ++prefsRequestSeq;
    if (!session.isSameSession()) return;
    const api = session.user?.accountType === 'central' ? createAuthenticatedApi() : createApi();
    try {
      const res = await api.get<PrefsResponse>('/api/profile/content-social-preferences');
      if (!session.isSameSession() || request !== prefsRequestSeq) return;
      const d = res.data ?? {};
      if (typeof d.allowNsfw !== 'boolean') {
        set({ loaded: true });
        return;
      }
      set({
        allowNsfw: !!d.allowNsfw,
        nsfwLewds: !!d.nsfwLewds,
        nsfwBlood: !!d.nsfwBlood,
        nsfwGore: !!d.nsfwGore,
        serverPrefs: d,
        loaded: true,
      });
    } catch {
      if (session.isSameSession() && request === prefsRequestSeq) set({ loaded: true });
    }
  },

  savePrefs: async (patch) => {
    const session = captureAccountSession();
    if (!session.isSameSession()) return;
    const previous = pickNsfw(get());
    // Apply optimistically, roll back if the save fails.
    set(patch);
    // Without the full record, PUT would reset the non-NSFW prefs to defaults.
    if (Object.keys(get().serverPrefs).length === 0) {
      await get().loadPrefs();
      if (!session.isSameSession()) return;
      if (Object.keys(get().serverPrefs).length === 0) {
        set(previous);
        return;
      }
      set(patch);
    }
    const payload = { ...get().serverPrefs, ...pickNsfw(get()) };
    if (!session.isSameSession()) return;
    const isCentral = session.user?.accountType === 'central';
    let savedPrefs: PrefsResponse;
    try {
      const res = await (isCentral ? createAuthenticatedApi() : createApi())
        .put<PrefsResponse>('/api/profile/content-social-preferences', payload);
      if (!session.isSameSession()) return;
      savedPrefs = { ...payload, ...(res.data ?? {}) };
      set({ serverPrefs: savedPrefs });
      // Other Realms pick up the new values the next time they are opened.
      if (isCentral) forgetRealmContentPrefsSync(savedPrefs);
    } catch {
      if (session.isSameSession()) set(previous);
      return;
    }

    const servers = useServerStore.getState();
    const activeServer = servers.activeServerId ? servers.byId(servers.activeServerId) : null;
    if (!activeServer) return;
    if (isCentral) {
      // Selection holds the Realm socket and cached channels until the new
      // Central setting has been verified there. A failed mirror stays blocked
      // with a retry instead of exposing channels under an older Realm value.
      await servers.setActiveServer(activeServer.id);
      return;
    }
    const realmApi = createApi(activeServer.url, activeServer.token || undefined);
    try {
      // Local accounts can refresh their own Realm channel list directly.
      if (!session.isSameSession()) return;
      const res = await realmApi.get<Channel[]>('/api/channels');
      if (session.isSameSession() && useServerStore.getState().activeServerId === activeServer.id) {
        useServerStore.getState().setChannels(activeServer.id, res.data ?? []);
      }
    } catch {
      // Central/local preferences already persisted; a Realm refresh can retry
      // when this Realm is reopened, so do not roll back the saved setting.
    }
  },
}));
