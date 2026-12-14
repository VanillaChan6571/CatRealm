import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PinnedItem } from './pinnedStore';

// Sidebar layout, per realm: which categories are folded, and which channels
// are pinned to their category (they stay visible when it's folded).

const key = (serverUrl: string, id: string) => `${serverUrl}|${id}`;

/** The channel whose pin options Mewna is asking about. */
export type PinOptionsTarget = {
  serverUrl: string;
  channelId: string;
  channelName: string;
  // What a taskbar pin for this channel looks like.
  taskbarItem: PinnedItem;
};

interface SidebarLayoutState {
  collapsedCategories: Record<string, true>;
  categoryPins: Record<string, true>;
  // The Central account this device copy was last synced for (null: never).
  ownerId: string | null;
  // Last layout accepted by Central. Keeping this across reloads lets the sync
  // distinguish offline edits from changes made on another device.
  syncedSnapshot: string | null;
  // Local state at the first pull attempt, before Central has ever synced here.
  // Edits made during an offline first login remain distinguishable on retry.
  initialSnapshot: string | null;
  pinOptions: PinOptionsTarget | null;
  isCollapsed: (serverUrl: string, categoryKey: string) => boolean;
  toggleCollapsed: (serverUrl: string, categoryKey: string) => void;
  isCategoryPinned: (serverUrl: string, channelId: string) => boolean;
  setCategoryPinned: (serverUrl: string, channelId: string, pinned: boolean) => void;
  openPinOptions: (target: PinOptionsTarget) => void;
  closePinOptions: () => void;
  // Replace the whole layout (from Central sync).
  replaceLayout: (layout: { collapsedCategories: Record<string, true>; categoryPins: Record<string, true> }, ownerId: string) => void;
  setInitialSnapshot: (snapshot: string | null) => void;
  clearLayout: () => void;
}

export const useSidebarLayoutStore = create<SidebarLayoutState>()(
  persist(
    (set, get) => ({
      collapsedCategories: {},
      categoryPins: {},
      ownerId: null,
      syncedSnapshot: null,
      initialSnapshot: null,
      pinOptions: null,
      isCollapsed: (serverUrl, categoryKey) => !!get().collapsedCategories[key(serverUrl, categoryKey)],
      toggleCollapsed: (serverUrl, categoryKey) => set((state) => {
        const k = key(serverUrl, categoryKey);
        const next = { ...state.collapsedCategories };
        if (next[k]) delete next[k];
        else next[k] = true;
        return { collapsedCategories: next };
      }),
      isCategoryPinned: (serverUrl, channelId) => !!get().categoryPins[key(serverUrl, channelId)],
      setCategoryPinned: (serverUrl, channelId, pinned) => set((state) => {
        const k = key(serverUrl, channelId);
        if (!!state.categoryPins[k] === pinned) return state;
        const next = { ...state.categoryPins };
        if (pinned) next[k] = true;
        else delete next[k];
        return { categoryPins: next };
      }),
      openPinOptions: (target) => set({ pinOptions: target }),
      closePinOptions: () => set({ pinOptions: null }),
      replaceLayout: (layout, ownerId) => set({ ...layout, ownerId }),
      setInitialSnapshot: (initialSnapshot) => set({ initialSnapshot }),
      clearLayout: () => set({ collapsedCategories: {}, categoryPins: {}, ownerId: null, syncedSnapshot: null, initialSnapshot: null, pinOptions: null }),
    }),
    {
      name: 'catrealm.sidebar-layout',
      partialize: (state) => ({ collapsedCategories: state.collapsedCategories, categoryPins: state.categoryPins, ownerId: state.ownerId, syncedSnapshot: state.syncedSnapshot, initialSnapshot: state.initialSnapshot }),
    },
  ),
);
