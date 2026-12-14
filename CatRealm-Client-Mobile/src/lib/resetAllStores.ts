/**
 * Clears all user-specific store state on account switch.
 * Each store is reset to its empty initial values so the incoming
 * account starts with a clean slate.
 */

import { useMessageStore } from '@/stores/messageStore';
import { useDMStore } from '@/stores/dmStore';
import { useFriendStore } from '@/stores/friendStore';
import { useGroupChatStore } from '@/stores/groupChatStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { resetNotificationCache, useNotificationStore } from '@/stores/notificationStore';
import { usePushSettingsStore } from '@/stores/pushSettingsStore';
import { useServerStore, cancelPendingServerSync } from '@/stores/serverStore';
import { useChannelStore } from '@/stores/channelStore';
import { useBlockedUsersStore } from '@/stores/blockedUsersStore';
import { useDmPinStore } from '@/stores/dmPinStore';
import { invalidateAccountSession } from './accountSession';
import { usePersonalNotesStore } from '@/stores/personalNotesStore';
import { useTheaterStore } from '@/stores/theaterStore';
import { useTheaterChatPreviewStore } from '@/stores/theaterChatPreviewStore';
import { useCallStore } from '@/stores/callStore';
import { useVoiceStore } from '@/stores/voiceStore';
import { useWorkItemStore } from '@/stores/workItemStore';
import { useUIStore } from '@/stores/uiStore';
import { useContentSocialStore } from '@/stores/contentSocialStore';
import { forgetRealmContentPrefsSync } from '@/lib/realmContentPrefs';

export function resetAllStores() {
  invalidateAccountSession();
  useContentSocialStore.getState().reset();
  forgetRealmContentPrefsSync();
  // Close before auth/navigation can unmount the app layout. The viewer's
  // subscription then releases its decrypted-file lease synchronously.
  useUIStore.getState().closeMediaViewer();
  resetNotificationCache();
  cancelPendingServerSync();
  useTheaterStore.getState().leaveTheater();
  useTheaterChatPreviewStore.getState().clear();
  useVoiceStore.getState().leaveChannel();
  useCallStore.getState().endCall();
  usePersonalNotesStore.getState().reset();
  useMessageStore.getState().reset();
  useWorkItemStore.getState().reset();
  useDmPinStore.getState().reset();

  useDMStore.setState({
    conversations: [],
    messages: {},
    loading: {},
    latestPageStatus: {},
    hasMore: {},
    oldestCursor: {},
    activeConversationId: null,
    typingByConversation: {},
  });

  useFriendStore.setState({
    friends: [],
    incoming: [],
    outgoing: [],
    nicknames: [],
    personalRoles: [],
    roleAssignments: {},
    loading: false,
    error: null,
  });

  useGroupChatStore.setState({
    groups: [],
    messagesByGroup: {},
    keysByGroup: {},
  });

  usePresenceStore.setState({
    byUserId: {},
    centralByUserId: {},
    onlineUsers: [],
    allMembers: [],
  });

  useNotificationStore.setState({
    items: [],
    summary: null,
    loaded: false,
  });
  usePushSettingsStore.getState().reset();

  useServerStore.setState({
    servers: [],
    serverLayout: [],
    serverFolders: [],
    rawSyncedServers: [],
    serverSyncStatus: 'idle',
    serverSyncMessage: null,
    activeServerId: null,
    realmChannelSyncPending: null,
    realmChannelSyncFailed: null,
    channels: {},
    categories: {},
    roles: {},
    onlineUsers: {},
  });

  useChannelStore.setState({
    drafts: {},
    scrollOffsets: {},
    lastChannelByServer: {},
    activeChannelId: null,
    unreadByChannel: {},
    mentionByChannel: {},
  });

  useBlockedUsersStore.setState({ blockedUsers: new Set<string>() });
}
