// Other account stores are outside this regression; keep reset side effects local.
jest.mock('../accountSession', () => ({ invalidateAccountSession: jest.fn() }));
jest.mock('@/stores/messageStore', () => ({ useMessageStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/dmStore', () => ({ useDMStore: { setState: jest.fn() } }));
jest.mock('@/stores/friendStore', () => ({ useFriendStore: { setState: jest.fn() } }));
jest.mock('@/stores/groupChatStore', () => ({ useGroupChatStore: { setState: jest.fn() } }));
jest.mock('@/stores/presenceStore', () => ({ usePresenceStore: { setState: jest.fn() } }));
jest.mock('@/stores/notificationStore', () => ({ resetNotificationCache: jest.fn(), useNotificationStore: { setState: jest.fn() } }));
jest.mock('@/stores/pushSettingsStore', () => ({ usePushSettingsStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/serverStore', () => ({ cancelPendingServerSync: jest.fn(), useServerStore: { setState: jest.fn() } }));
jest.mock('@/stores/channelStore', () => ({ useChannelStore: { setState: jest.fn() } }));
jest.mock('@/stores/blockedUsersStore', () => ({ useBlockedUsersStore: { setState: jest.fn() } }));
jest.mock('@/stores/dmPinStore', () => ({ useDmPinStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/personalNotesStore', () => ({ usePersonalNotesStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/theaterStore', () => ({ useTheaterStore: { getState: () => ({ leaveTheater: jest.fn() }) } }));
jest.mock('@/stores/theaterChatPreviewStore', () => ({ useTheaterChatPreviewStore: { getState: () => ({ clear: jest.fn() }) } }));
jest.mock('@/stores/callStore', () => ({ useCallStore: { getState: () => ({ endCall: jest.fn() }) } }));
jest.mock('@/stores/voiceStore', () => ({ useVoiceStore: { getState: () => ({ leaveChannel: jest.fn() }) } }));
jest.mock('@/stores/workItemStore', () => ({ useWorkItemStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/contentSocialStore', () => {
  const reset = jest.fn();
  return { useContentSocialStore: { getState: () => ({ reset }) } };
});
jest.mock('@/lib/realmContentPrefs', () => ({ forgetRealmContentPrefsSync: jest.fn() }));

import { useUIStore } from '@/stores/uiStore';
import type { File } from 'expo-file-system';
import { releaseDmMediaFile, retainDmMediaFile, retainDmMediaForViewer } from '../ephemeralDmMedia';
import { resetAllStores } from '../resetAllStores';
import { useContentSocialStore } from '@/stores/contentSocialStore';
import { forgetRealmContentPrefsSync } from '@/lib/realmContentPrefs';

test('sign-out reset releases an open decrypted viewer before the next account opens', () => {
  const oldUri = 'file:///cache/dm-open-old.png';
  const decrypted = { uri: oldUri, delete: jest.fn() } as unknown as File;
  retainDmMediaFile(decrypted);
  retainDmMediaForViewer(decrypted);
  useUIStore.getState().openMediaViewer(oldUri, 'old.png', [{
    url: oldUri, name: 'old.png', kind: 'image', decryptedLocal: true, mime: 'image/png',
  }]);
  expect(useUIStore.getState().mediaViewerOpen).toBe(true);
  // The message row unmounts first; the viewer must own the file until reset.
  releaseDmMediaFile(oldUri);
  expect(decrypted.delete).not.toHaveBeenCalled();

  resetAllStores();
  expect(useContentSocialStore.getState().reset).toHaveBeenCalledTimes(1);
  expect(forgetRealmContentPrefsSync).toHaveBeenCalledTimes(1);
  expect(useUIStore.getState()).toMatchObject({
    mediaViewerOpen: false, mediaViewerUrl: null, mediaViewerName: null, mediaViewerItems: [],
  });
  expect(decrypted.delete).toHaveBeenCalledTimes(1);

  useUIStore.getState().openMediaViewer('https://example.org/new.png', 'new.png');
  expect(useUIStore.getState().mediaViewerItems).toEqual([{ url: 'https://example.org/new.png', name: 'new.png' }]);
  expect(useUIStore.getState().mediaViewerItems.some((item) => item.url === oldUri)).toBe(false);
  useUIStore.getState().closeMediaViewer();
});
