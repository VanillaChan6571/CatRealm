/**
 * Server channel chat — message list + composer wired to messageStore + socket.
 * Behavior and visual hierarchy should stay aligned with the desktop chat
 * surface in CatRealm-Client/src/components/chat.
 */

import { memo, useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { View, FlatList, StyleSheet, ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, TouchableOpacity, Pressable as RNPressable, TextInput, Alert, Share, Image } from 'react-native';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useComposerKeyboardInset } from '@/hooks/useComposerKeyboardInset';
import { AnimatedTypingBar } from '@/components/AnimatedTypingBar';
import { dismissKeyboard } from '@/lib/dismissKeyboard';
import { useFocusEffect } from "expo-router/react-navigation";
import { useLocalSearchParams, useRouter } from 'expo-router';
import { EllipsisVertical, Hash, MessageSquareText, Monitor, Search, Smartphone, Users, X, CornerUpLeft, Pin } from 'lucide-react-native';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/theme';
import { ActionMenuSheet, SecureServerInfoModal, Text, IconBtn, Avatar, BotBadge, MobileComposer, Pressable, MessageActionSheet, MessageReactionsSheet, SafetyReportSheet, type SafetyReportTarget, Sheet, ServerRulesView, ForumChannelView, SwipeableMessageRow, SwipeSidebarContainer } from '@/components';
import { VoiceChannelContent } from '@/components/VoiceChannelContent';
import { ChannelIcon } from '@/components/ChannelIcon';
import { TrackerChannelView } from '@/components/workitems/TrackerChannelView';
import { BoardChannelView } from '@/components/workitems/BoardChannelView';
import { useServerStore } from '@/stores/serverStore';
import { useMessageStore } from '@/stores/messageStore';
import { useChannelStore } from '@/stores/channelStore';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { createAuthenticatedApi } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { getOrigin, useExpressionLookup } from '@/lib/expressionCache';
import { RoleNameText, setRgbFlowScrolling } from '@/lib/roleStyles';
import { fetchIconByTitle } from '@/lib/gameLibraryIcons';
import { useListeningArt } from '@/lib/lastfmAlbumArt';
import type { Channel, Message, OnlineUser, Reaction } from '@/types';
import type { ComposerSendOptions } from '@/components/MobileComposer';
import { hasChannelPermission, PERMISSIONS } from '@/utils/permissions';
import { ChannelMessageRow } from '@/components/ChannelMessageRow';
import { useDeviceLayout } from '@/hooks/useDeviceLayout';
import { TABLET_LEFT_COLUMN_WIDTH } from '@/components/tablet/TabletShell';
import { TABLET_RIGHT_PANE_WIDTH, tabletRightPaneDocked } from '@/lib/tabletPaneLayout';
import { DOCK_HEIGHT, dockBottomInset } from '@/lib/dockLayout';
import { markRealmChannelRead } from '@/lib/realmReadState';
import { ServerMentionProvider } from '@/components/MentionText';
import { useVisibleChannelMemberIds, filterMembersByVisibleIds } from '@/hooks/useVisibleChannelMemberIds';
import { debugLog, debugTap } from '@/lib/debugLog';
import { clearImageMemoryCache } from '@/lib/imageCache';
import { hideReportedAttachments, hideReportedLinks, reportableSafetyArtifacts, safetyHiddenArtifactKeys } from '@/lib/safetyReporting';
import { useTopBarPadding } from '@/hooks/useTopBarPadding';
import { captureAccountSession } from '@/lib/accountSession';

const EMPTY_CHANNELS: Channel[] = [];
const EMPTY_CATEGORIES: { id: string; name: string; position: number }[] = [];
const EMPTY_MESSAGES: Message[] = [];
const EMPTY_TYPING_USERS: string[] = [];
const EMPTY_MEMBERS: OnlineUser[] = [];
type PendingChannelMessage = {
  id: string;
  content: string;
  attachmentCount: number;
  status: 'awaiting' | 'unconfirmed';
  localPending: true;
};

function isPendingChannelMessage(message: Message | PendingChannelMessage): message is PendingChannelMessage {
  return 'localPending' in message;
}
// Each channel is its own screen, so the tablet right pane would otherwise start at its final
// state and never animate on a channel change. The next screen starts from where this one was.
let lastTabletPaneShown: boolean | null = null;

type MemberEntry = OnlineUser & {
  offline?: boolean;
};

type RoleGroup = {
  key: string;
  label: string;
  roleIcon: string | null;
  offline: boolean;
  users: MemberEntry[];
};

function isOfflineLikeStatus(status: unknown): boolean {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  return normalized === 'invisible' || normalized === 'offline';
}

function mergeMemberPresence(base: OnlineUser | undefined, live: OnlineUser): MemberEntry {
  const hasCustomStatusText = Object.prototype.hasOwnProperty.call(live, 'customStatusText');
  const hasActivityType = Object.prototype.hasOwnProperty.call(live, 'activityType');
  const hasActivityText = Object.prototype.hasOwnProperty.call(live, 'activityText');
  const hasActivityStartedAt = Object.prototype.hasOwnProperty.call(live, 'activityStartedAt');
  const hasStatus = Object.prototype.hasOwnProperty.call(live, 'status');
  const merged = {
    ...(base ?? {}),
    ...live,
    status: hasStatus ? (live.status ?? undefined) : undefined,
    customStatusText: hasCustomStatusText ? (live.customStatusText ?? null) : (base?.customStatusText ?? null),
    activityType: hasActivityType ? (live.activityType ?? null) : (base?.activityType ?? null),
    activityText: hasActivityText ? (live.activityText ?? null) : (base?.activityText ?? null),
    activityStartedAt: hasActivityStartedAt ? (live.activityStartedAt ?? null) : (base?.activityStartedAt ?? null),
  } as MemberEntry;

  const offline = isOfflineLikeStatus(merged.status);
  return {
    ...merged,
    offline,
    status: offline ? 'invisible' : merged.status,
  };
}

function buildMemberList(allMembers: OnlineUser[], onlineUsers: OnlineUser[]): MemberEntry[] {
  const seen = new Set<string>();
  const result: MemberEntry[] = [];
  const allMembersById = new Map(allMembers.map((member) => [member.id, member]));

  for (const user of onlineUsers) {
    seen.add(user.id);
    result.push(mergeMemberPresence(allMembersById.get(user.id), user));
  }

  for (const user of allMembers) {
    if (!seen.has(user.id)) {
      result.push({ ...user, status: undefined, offline: true });
    }
  }

  return result;
}

function resolveRoleIconUrl(roleIcon: string | null | undefined, serverUrl: string | null) {
  if (!roleIcon) return null;
  if (roleIcon.startsWith('http://') || roleIcon.startsWith('https://')) return roleIcon;
  if (!serverUrl) return null;
  return `${serverUrl}${roleIcon.startsWith('/') ? roleIcon : '/' + roleIcon}`;
}

function formatMemberSubtitle(member: MemberEntry, listeningLabel: string): string {
  const withSnake = member as MemberEntry & {
    custom_status_text?: string | null;
    activity_type?: string | null;
    activity_text?: string | null;
  };
  const activityType = member.activityType ?? withSnake.activity_type ?? null;
  const activityText = member.activityText ?? withSnake.activity_text ?? null;
  const customStatusText = member.customStatusText ?? withSnake.custom_status_text ?? null;
  const label = activityType === 'Listening' ? listeningLabel : activityType;
  if (activityText) return `${label ? `${label} ` : ''}${activityText}`;
  if (customStatusText) return customStatusText;
  return '';
}

const TabletMemberRow = memo(function TabletMemberRow({
  member,
  theme,
  channelServerUrl,
}: {
  member: MemberEntry;
  theme: ReturnType<typeof useTheme>;
  channelServerUrl: string | null;
}) {
  const router = useRouter();
  const withSnake = member as MemberEntry & {
    activity_type?: string | null;
    activity_text?: string | null;
  };
  const activityType = member.activityType ?? withSnake.activity_type ?? null;
  const activityText = member.activityText ?? withSnake.activity_text ?? null;
  const { t } = useTranslation();
  const subtitle = formatMemberSubtitle(member, t('lastfm.listeningTo'));
  const isPlaying = (activityType ?? '').toLowerCase() === 'playing' && !!activityText;
  const isListening = activityType === 'Listening' && !!activityText;
  const listeningArtUrl = useListeningArt(activityType, activityText);
  const [gameIconUrl, setGameIconUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isPlaying || !activityText) {
      setGameIconUrl(null);
      return;
    }
    let cancelled = false;
    fetchIconByTitle(activityText).then((url) => {
      if (!cancelled) setGameIconUrl(url);
    }).catch(() => {
      if (!cancelled) setGameIconUrl(null);
    });
    return () => {
      cancelled = true;
    };
  }, [isPlaying, activityText]);

  const offline = !!member.offline;
  const hasDesktop = !!member.clients?.includes('desktop');
  const hasMobile = !!member.clients?.includes('mobile');
  const memberStatus = member.status ?? null;

  return (
    <Pressable haptic onPress={() => router.push({ pathname: '/profile/[userId]', params: { userId: member.id, context: 'server' } })} style={[styles.tabletMemberRow, offline && styles.tabletMemberRowOffline]}>
      <Avatar
        username={member.displayName ?? member.username}
        uri={member.avatar ?? null}
        baseUrl={channelServerUrl ?? undefined}
        status={offline ? null : memberStatus}
        size={36}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, minWidth: 0 }}>
          <RoleNameText
            color={offline ? theme.colors.text3 : (member.roleColor ?? null)}
            styleType={offline ? null : (member.roleStyleType ?? null)}
            styleColors={offline ? null : (member.roleStyleColors ?? null)}
            numberOfLines={1}
            style={[styles.tabletMemberName, { flex: 1 }]}
          >
            {(member.isOwner || member.role === 'owner') ? `♛ ${member.displayName ?? member.username}` : (member.displayName ?? member.username)}
          </RoleNameText>
          {(member.isBot || member.accountType === 'bot') ? <BotBadge /> : null}
          {!offline && hasDesktop && (
            <Monitor
              size={10}
              color={
                memberStatus === 'away' ? theme.colors.warning
                : memberStatus === 'sleeping' ? '#eab308'
                : theme.colors.online
              }
            />
          )}
          {!offline && hasMobile && (
            <Smartphone
              size={10}
              color={
                memberStatus === 'away' ? theme.colors.warning
                : memberStatus === 'sleeping' ? '#eab308'
                : theme.colors.online
              }
            />
          )}
        </View>
        {!offline && subtitle ? (
          <View style={styles.tabletMemberSubtitleRow}>
            {isPlaying ? (
              gameIconUrl ? (
                <Image source={{ uri: gameIconUrl }} style={styles.tabletActivityIcon} resizeMode="cover" />
              ) : (
                <Text variant="caption">🎮</Text>
              )
            ) : isListening ? (
              listeningArtUrl ? (
                <Image source={{ uri: listeningArtUrl }} style={styles.tabletActivityIcon} resizeMode="cover" />
              ) : (
                <Text variant="caption">🎵</Text>
              )
            ) : null}
            <Text variant="caption" color={theme.colors.text3} numberOfLines={1} style={{ flex: 1 }}>
              {subtitle}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

function groupMembersByRole(members: MemberEntry[]): RoleGroup[] {
  const online = members.filter((user) => !user.offline);
  const offline = members.filter((user) => user.offline);
  const roleMap = new Map<string, RoleGroup>();
  for (const user of online) {
    if (user.roleHoist && user.roleName) {
      const key = user.roleName;
      if (!roleMap.has(key)) {
        roleMap.set(key, {
          key,
          label: user.roleName,
          roleIcon: user.roleIcon ?? null,
          offline: false,
          users: [],
        });
      }
      roleMap.get(key)!.users.push(user);
    } else {
      const key = '__members__';
      if (!roleMap.has(key)) {
        roleMap.set(key, { key, label: 'Members', roleIcon: null, offline: false, users: [] });
      }
      roleMap.get(key)!.users.push(user);
    }
  }
  const groups = Array.from(roleMap.values()).sort((a, b) => {
    const posA = a.users[0]?.rolePosition ?? 0;
    const posB = b.users[0]?.rolePosition ?? 0;
    return posB - posA;
  });
  if (offline.length > 0) {
    groups.push({ key: '__offline__', label: 'Offline', roleIcon: null, offline: true, users: offline });
  }
  return groups;
}

// ─── Screen ───────────────────────────────────────────────────────────────────

/**
 * Keyed by realm and channel so switching mounts a fresh screen. Reusing the
 * previous instance showed the old realm's messages and header until its
 * effects caught up with the new params.
 */
export default function ChannelRoute() {
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  return <ChannelScreen key={`${String(serverId)}:${String(channelId)}`} />;
}

function ChannelScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const { isTablet, width: windowWidth } = useDeviceLayout();
  // Beside the chat when it fits (landscape); over the chat when it would squeeze it (portrait).
  const rightPaneDocked = tabletRightPaneDocked(windowWidth, TABLET_LEFT_COLUMN_WIDTH);
  const insets = useSafeAreaInsets();
  // Header buttons step clear of a side status area (the iPhone Duo's cover screen).
  const topBarPadding = useTopBarPadding(theme.spacing.sm);
  // Tablet side panes run under the bottom dock; keep their last rows scrollable above it.
  const paneListStyle = { paddingBottom: 16 + DOCK_HEIGHT + dockBottomInset(insets.bottom) };
  const router = useRouter();
  const { serverId: rawServerId, channelId: rawChannelId } = useLocalSearchParams<{
    serverId: string;
    channelId: string;
  }>();
  const serverId = Array.isArray(rawServerId) ? rawServerId[0] : rawServerId;
  const channelId = Array.isArray(rawChannelId) ? rawChannelId[0] : rawChannelId;

  const servers = useServerStore((s) => s.servers);
  const channelsByServer = useServerStore((s) => s.channels);
  const categoriesByServer = useServerStore((s) => s.categories);
  const presenceOnlineUsers = usePresenceStore((s) => s.onlineUsers);
  const presenceAllMembers = usePresenceStore((s) => s.allMembers);
  const activeServerId = useServerStore((s) => s.activeServerId);
  const realmChannelSyncPending = useServerStore((s) => s.realmChannelSyncPending);
  const realmChannelSyncFailed = useServerStore((s) => s.realmChannelSyncFailed);
  const setActiveServer = useServerStore((s) => s.setActiveServer);
  const server = useMemo(
    () => (serverId ? servers.find((entry) => entry.id === serverId) : undefined),
    [servers, serverId],
  );
  const channels = useMemo(
    () => (serverId ? (channelsByServer[serverId] ?? EMPTY_CHANNELS) : EMPTY_CHANNELS),
    [channelsByServer, serverId],
  );
  const categories = useMemo(
    () => (serverId ? (categoriesByServer[serverId] ?? EMPTY_CATEGORIES) : EMPTY_CATEGORIES),
    [categoriesByServer, serverId],
  );
  const channel = channels.find((c) => c.id === channelId);
  const [boardSwipePosition, setBoardSwipePosition] = useState<{ channelId: string; atLeftEdge: boolean } | null>(null);
  // Tracker and Board channels have no message stream; they render their own views.
  const isWorkChannel = channel?.type === 'tracker' || channel?.type === 'board';
  const onlineMembers = serverId ? presenceOnlineUsers : EMPTY_MEMBERS;

  const messages = useMessageStore((s) => channel && realmChannelSyncPending !== serverId
    && realmChannelSyncFailed !== serverId ? (s.byChannel[channelId] ?? EMPTY_MESSAGES) : EMPTY_MESSAGES);
  const [pendingMessages, setPendingMessages] = useState<PendingChannelMessage[]>([]);
  const sendInFlightRef = useRef(false);
  const [sendInFlight, setSendInFlight] = useState(false);
  useEffect(() => {
    setPendingMessages((current) => {
      const remaining = current.filter((pending) => !messages.some((message) => message.client_nonce === pending.id));
      return remaining.length === current.length ? current : remaining;
    });
  }, [messages]);
  const earliestId = useMessageStore((s) => s.earliestId[channelId] ?? null);
  const hasMore = useMessageStore((s) => s.hasMore[channelId] ?? true);
  const loading = useMessageStore((s) => s.loading[channelId] ?? false);
  const loadingOlder = useMessageStore((s) => s.loadingOlder[channelId] ?? false);
  const typingUsers = useMessageStore((s) => s.typingByChannel[channelId] ?? EMPTY_TYPING_USERS);
  const fetchMessages = useMessageStore((s) => s.fetchMessages);
  const requestEdit = useMessageStore((s) => s.requestEdit);
  const requestDelete = useMessageStore((s) => s.requestDelete);

  const draft = useChannelStore((s) => s.drafts[channelId]?.text ?? '');
  const setDraft = useChannelStore((s) => s.setDraft);
  const clearDraft = useChannelStore((s) => s.clearDraft);
  const setLastChannelForServer = useChannelStore((s) => s.setLastChannelForServer);
  const setActiveChannelInStore = useChannelStore((s) => s.setActiveChannel);
  const resetChannelCounts = useChannelStore((s) => s.resetCounts);
  const pinnedMessages = useChannelStore((s) => s.pinnedByChannel[channelId] ?? EMPTY_MESSAGES);
  const fetchPins = useChannelStore((s) => s.fetchPins);
  const pinMessage = useChannelStore((s) => s.pinMessage);
  const unpinMessage = useChannelStore((s) => s.unpinMessage);

  const selfUser = useAuthStore((s) => s.user);
  const isRealmOwner = selfUser?.isOwner || selfUser?.role === 'owner';
  const canReact = Boolean(isRealmOwner || hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.ADD_REACTIONS));
  const canUseExternalEmotes = Boolean(isRealmOwner || hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.USE_EXTERNAL_EMOTES));
  const canUseExternalStickers = Boolean(isRealmOwner || hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.USE_EXTERNAL_STICKERS));
  const serverInfo = useAuthStore((s) => s.serverInfo);
  const authServerUrl = useAuthStore((s) => s.serverUrl);
  const channelServerUrl =
    server?.url ??
    (serverId && getOrigin(serverId)
      ? serverId
      : selfUser?.accountType === 'local'
        ? authServerUrl
        : null);
  const expressionLookup = useExpressionLookup(channelServerUrl);
  const setChannelsSheetOpen = useUIStore((s) => s.setChannelsSheetOpen);
  const setMembersSheetOpen = useUIStore((s) => s.setMembersSheetOpen);
  const setSearchOpen = useUIStore((s) => s.setSearchOpen);
  const setActiveChannelId = useUIStore((s) => s.setActiveChannelId);

  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingActiveRef = useRef(false);
  const typingSentAtRef = useRef(0);
  const [activeMessage, setActiveMessage] = useState<Message | null>(null);
  const [safetyReportTarget, setSafetyReportTarget] = useState<SafetyReportTarget | null>(null);
  const [locallyHiddenSafetyKeys, setLocallyHiddenSafetyKeys] = useState<Record<string, string[]>>({});
  const [replyToMessage, setReplyToMessage] = useState<Message | null>(null);
  const [reactionsSheetState, setReactionsSheetState] = useState<{ open: boolean; reactions: ReadonlyArray<Reaction> | null; initialEmoji: string | null }>({ open: false, reactions: null, initialEmoji: null });
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [secureInfoOpen, setSecureInfoOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threads, setThreads] = useState<Array<{ id: string; name: string; created_at: number }>>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [isScrollingOld, setIsScrollingOld] = useState(false);
  const [historyHeadId, setHistoryHeadId] = useState<string | null>(null);
  const [createThreadOpen, setCreateThreadOpen] = useState(false);
  const [createThreadName, setCreateThreadName] = useState('');
  const [createThreadLoading, setCreateThreadLoading] = useState(false);
  const [tabletMembersVisible, setTabletMembersVisible] = useState(rightPaneDocked && !isWorkChannel);
  const [tabletRightPaneMode, setTabletRightPaneMode] = useState<'members' | 'threads' | 'pins'>('members');
  const [secureModeLockedFallback, setSecureModeLockedFallback] = useState(false);
  const createThreadMessageRef = useRef<Message | null>(null);
  const flatListRef = useRef<FlatList<Message | PendingChannelMessage>>(null);
  const lastSnapshotLogAtRef = useRef(0);
  const lastScrollOldRef = useRef(false);
  const warpingToCurrentRef = useRef(false);
  const newestMessageIdRef = useRef<string | null>(null);
  const frozenMessagesRef = useRef<Message[] | null>(null);
  newestMessageIdRef.current = messages[messages.length - 1]?.id ?? null;
  useEffect(() => {
    warpingToCurrentRef.current = false;
    setHistoryHeadId(null);
  }, [channelId]);
  const translateY = useSharedValue(0);
  const kbStyle = useAnimatedStyle(() => ({
    // iOS phones only. Android lifts just the composer (edge-to-edge keeps the
    // window full height); translating there moved the header off-screen.
    transform: [{ translateY: Platform.OS === 'ios' && !isTablet ? translateY.value : 0 }],
  }));

  const fetchChannelMessages = useCallback((before?: string) => {
    if (!channel || activeServerId !== serverId || realmChannelSyncPending === serverId
      || realmChannelSyncFailed === serverId) return;
    if (selfUser?.accountType === 'central') {
      if (!server?.url || !server.token) return;
      void fetchMessages(channelId, before, { serverUrl: server.url, token: server.token });
      return;
    }
    void fetchMessages(channelId, before);
  }, [channelId, fetchMessages, selfUser?.accountType, server?.token, server?.url,
    channel, activeServerId, serverId, realmChannelSyncPending, realmChannelSyncFailed]);

  // A non-empty cache may contain only live socket messages, not history.
  // Fetch the latest page on entry and again when realm credentials arrive.
  useEffect(() => {
    if (isWorkChannel) return;
    fetchChannelMessages();
  }, [fetchChannelMessages, isWorkChannel]);

  // iOS: phones translate the whole screen, tablets use KeyboardAvoidingView,
  // so the composer only needs its gap. Android lifts the composer itself.
  const composerBottom = useComposerKeyboardInset({
    keyboardGap: 8,
    enabled: Platform.OS === 'android' || !isTablet,
  });
  useEffect(() => {
    if (Platform.OS !== 'ios' || isTablet) {
      translateY.value = 0;
      return;
    }
    const show = Keyboard.addListener('keyboardWillShow', (e) => {
      translateY.value = withTiming(-e.endCoordinates.height, { duration: e.duration || 250 });
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => {
      translateY.value = withTiming(0, { duration: e.duration || 250 });
    });
    return () => { show.remove(); hide.remove(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTablet]);

  // Trackers and boards need the full width, so the members pane slides away while one is
  // open and comes back with any other channel, as on desktop (useMemberListVisible).
  useEffect(() => {
    if (!isTablet) return;
    setTabletMembersVisible(rightPaneDocked && !isWorkChannel);
    setTabletRightPaneMode('members');
  }, [isTablet, rightPaneDocked, channelId, serverId, isWorkChannel]);

  // Docked, the pane's width animates on the UI thread so the channel content reflows with it
  // (a transform alone left the content to snap into place). Its 280pt inner column never
  // changes size, so the member list itself does not relayout. As an overlay the pane only
  // slides. Once opened it stays mounted (display: none when hidden), so reopening skips the
  // member list render.
  const [paneStartsShown] = useState(() => lastTabletPaneShown ?? tabletMembersVisible);
  const [paneLaidOut, setPaneLaidOut] = useState(paneStartsShown || tabletMembersVisible);
  const [paneMounted, setPaneMounted] = useState(paneStartsShown || tabletMembersVisible);
  const paneProgress = useSharedValue(paneStartsShown ? 1 : 0);
  useEffect(() => {
    if (!isTablet) return;
    lastTabletPaneShown = tabletMembersVisible;
    if (tabletMembersVisible) {
      setPaneMounted(true);
      setPaneLaidOut(true);
      paneProgress.value = withTiming(1, { duration: 220 });
    } else {
      paneProgress.value = withTiming(0, { duration: 200 }, (finished) => {
        if (finished) runOnJS(setPaneLaidOut)(false);
      });
    }
  }, [isTablet, tabletMembersVisible, paneProgress]);
  const paneSlideStyle = useAnimatedStyle(() => (rightPaneDocked
    ? { width: paneProgress.value * TABLET_RIGHT_PANE_WIDTH, opacity: 0.4 + 0.6 * paneProgress.value }
    : { opacity: paneProgress.value, transform: [{ translateX: (1 - paneProgress.value) * TABLET_RIGHT_PANE_WIDTH }] }));

  // Join channel + load initial messages on mount
  useEffect(() => {
    debugLog('ChannelScreen', 'mount-join', {
      serverId,
      channelId,
      messagesCount: messages.length,
    });
    // Navigating between channels of a verified Realm keeps its socket live.
    // Explicit Realm opens and retries still run the preference check.
    if (serverId && useServerStore.getState().activeServerId !== serverId) void setActiveServer(serverId);
    if (serverId && channelId) setLastChannelForServer(serverId, channelId);
    setActiveChannelId(channelId);
    setActiveChannelInStore(channelId);
    if (channel && channelServerUrl && useServerStore.getState().activeServerId === serverId
      && useServerStore.getState().realmChannelSyncPending !== serverId
      && useServerStore.getState().realmChannelSyncFailed !== serverId) {
      getSocket(channelServerUrl)?.emit('channel:join', channelId);
    }
    return () => {
      debugLog('ChannelScreen', 'unmount-leave', { channelId });
      clearTimeout(typingTimerRef.current);
      typingActiveRef.current = false;
      setActiveChannelInStore(null);
      clearImageMemoryCache();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, channelId, setActiveServer, setLastChannelForServer, setActiveChannelId, setActiveChannelInStore, resetChannelCounts, fetchChannelMessages]);

  // A forum list only previews posts. Reading the list must not mark its posts read.
  useEffect(() => {
    if (!channel || channel.type === 'forum' || activeServerId !== serverId
      || realmChannelSyncPending === serverId || realmChannelSyncFailed === serverId) return;
    const session = captureAccountSession();
    resetChannelCounts(channelId);
    if (selfUser?.accountType === 'central' && channelServerUrl) {
      void createAuthenticatedApi().post('/api/notifications/read-stream', {
        streamKind: 'server', streamId: channelServerUrl, subsourceId: channelId,
      }).catch(() => {});
    }
    const readAuth = channelServerUrl ? { serverUrl: channelServerUrl, token: server?.token } : null;
    if (readAuth) markRealmChannelRead(readAuth, channelId);
    return () => { if (readAuth && session.isSameSession()) markRealmChannelRead(readAuth, channelId); };
  }, [channel?.type, channelId, channelServerUrl, server?.token, selfUser?.accountType, resetChannelCounts,
    activeServerId, serverId, realmChannelSyncPending, realmChannelSyncFailed]);

  useFocusEffect(
    useCallback(() => {
      return () => {
        clearImageMemoryCache();
      };
    }, []),
  );

  const handleLoadMore = useCallback(() => {
    debugLog('ChannelScreen', 'load-more:attempt', {
      channelId,
      loading,
      hasMore,
      earliestId,
    });
    if (!loading && hasMore && earliestId) {
      debugLog('ChannelScreen', 'load-more:fetch', { channelId, earliestId });
      fetchChannelMessages(earliestId);
    }
  }, [loading, hasMore, earliestId, channelId, fetchChannelMessages]);

  const handleChangeText = (text: string) => {
    debugLog('ChannelScreen', 'composer:change', { channelId, length: text.length });
    setDraft(channelId, text);
    const socket = channelServerUrl && channel && activeServerId === serverId
      && realmChannelSyncPending !== serverId && realmChannelSyncFailed !== serverId
      ? getSocket(channelServerUrl) : null;
    if (socket) {
      clearTimeout(typingTimerRef.current);
      if (!text.trim()) {
        if (typingActiveRef.current) socket.emit('typing:stop', { channelId });
        typingActiveRef.current = false;
        return;
      }
      // Re-announce every 2.5s while typing continues; desktop expires silent typers.
      if (!typingActiveRef.current || Date.now() - typingSentAtRef.current > 2500) {
        socket.emit('typing:start', { channelId });
        typingActiveRef.current = true;
        typingSentAtRef.current = Date.now();
      }
      typingTimerRef.current = setTimeout(() => {
        socket.emit('typing:stop', { channelId });
        typingActiveRef.current = false;
      }, 3000);
    }
  };

  const handleSend = (
    serializedText?: string,
    attachments?: { url: string; mime: string; size: number; thumbnailUrl?: string | null; isNsfw: boolean }[],
    _localAttachments?: unknown,
    options?: ComposerSendOptions,
  ) => {
    const text = (serializedText ?? draft).trim();
    debugTap('ChannelScreen', 'send-message', {
      channelId,
      textLength: text.length,
      hasAttachment: Boolean(attachments?.length),
      hasReply: Boolean(replyToMessage),
    });
    if ((!text && !attachments?.length) || sendInFlightRef.current) return false;
    const socket = channelServerUrl && channel && activeServerId === serverId
      && realmChannelSyncPending !== serverId && realmChannelSyncFailed !== serverId
      ? getSocket(channelServerUrl) : null;
    if (!socket?.connected) {
      Alert.alert('Message not sent', 'Reconnect to this realm and try again.');
      return false;
    }
    sendInFlightRef.current = true;
    setSendInFlight(true);
    const nonce = `mobile-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setPendingMessages((current) => [...current, {
      id: nonce,
      content: text,
      attachmentCount: attachments?.length ?? 0,
      status: 'awaiting',
      localPending: true,
    }]);
    setHistoryHeadId(null);
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
    const payload = {
      channelId,
      content: text,
      attachments: attachments?.map((attachment) => ({
        url: attachment.url,
        mime: attachment.mime,
        size: attachment.size,
        ...(attachment.thumbnailUrl ? { thumbnailUrl: attachment.thumbnailUrl } : {}),
      })) ?? [],
      nsfwTags: attachments?.some((attachment) => attachment.isNsfw) ? ['nsfw'] : [],
      ...(replyToMessage ? { replyToId: replyToMessage.id } : {}),
      voice_expires_at: options?.voiceExpiresAt ?? null,
      client_nonce: nonce,
    };
    setReplyToMessage(null);
    clearDraft(channelId);
    socket?.emit('typing:stop', { channelId });
    clearTimeout(typingTimerRef.current);
    typingActiveRef.current = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      setPendingMessages((current) => current.map((message) => message.id === nonce ? { ...message, status: 'unconfirmed' } : message));
      sendInFlightRef.current = false;
      setSendInFlight(false);
    }, 15000);
    socket.emit('message:send', payload, (ack: { status?: string; error?: string }) => {
      clearTimeout(timeout);
      if (ack?.status === 'ok') {
        setPendingMessages((current) => current.filter((message) => message.id !== nonce));
      } else {
        setPendingMessages((current) => current.filter((message) => message.id !== nonce));
        if (!timedOut && !useChannelStore.getState().drafts[channelId]?.text) setDraft(channelId, text);
        Alert.alert('Message not sent', ack?.error ?? 'Please try again.');
      }
      if (!timedOut) {
        sendInFlightRef.current = false;
        setSendInFlight(false);
      }
    });
    return true;
  };

  const handleAvatarPress = useCallback((userId: string) => {
    debugTap('ChannelScreen', 'avatar-press', { userId });
    router.push({ pathname: '/profile/[userId]', params: { userId, context: 'server' } });
  }, [router]);

  const handleMessageLongPress = useCallback((msg: Message) => {
    setActiveMessage((current) => current?.id === msg.id ? current : msg);
  }, []);

  const handleOpenReactions = useCallback((msg: Message, emoji?: string) => {
    setReactionsSheetState({ open: true, reactions: msg.reactions ?? null, initialEmoji: emoji ?? null });
  }, []);

  const handleToggleReaction = useCallback((messageId: string, emoji: string) => {
    if (!canReact) return;
    const socket = channelServerUrl && channel && activeServerId === serverId
      && realmChannelSyncPending !== serverId && realmChannelSyncFailed !== serverId
      ? getSocket(channelServerUrl) : null;
    if (!socket?.connected) {
      Alert.alert(t('common.error'), t('chat.reactionFailed'));
      return;
    }
    socket.emit('message:react', { messageId, channelId, emoji }, (reply: { status?: string; error?: string }) => {
      if (reply?.status !== 'ok') Alert.alert(t('common.error'), reply?.error || t('chat.reactionFailed'));
    });
  }, [canReact, channelId, t]);

  const handleScroll = useCallback((event: { nativeEvent: { contentOffset: { y: number } } }) => {
    const offsetY = event.nativeEvent.contentOffset.y;
    const distanceFromLatest = Math.abs(offsetY);
    if (distanceFromLatest < 50) {
      warpingToCurrentRef.current = false;
      // Scrolling back to the newest message should release the history anchor
      // just like tapping Warp To Current does.
      setHistoryHeadId(null);
    } else if (!warpingToCurrentRef.current && distanceFromLatest > 100) {
      setHistoryHeadId((current) => current ?? newestMessageIdRef.current);
    }
    const nextIsOld = distanceFromLatest > 9000;
    if (nextIsOld !== lastScrollOldRef.current) {
      lastScrollOldRef.current = nextIsOld;
      debugLog('ChannelScreen', 'scroll:old-state-changed', { offsetY, isOld: nextIsOld });
    }
    setIsScrollingOld(nextIsOld);
  }, []);

  const handleWarpToCurrent = useCallback(() => {
    debugTap('ChannelScreen', 'warp-to-current', { channelId });
    warpingToCurrentRef.current = true;
    setHistoryHeadId(null);
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
    setIsScrollingOld(false);
  }, [channelId]);

  // Hold the visible rows while reading history; new messages stay out of
  // FlatList until returning to the present. Older pages can still load.
  const displayMessages = useMemo(() => {
    const reversed = [...messages].reverse();
    if (!historyHeadId) {
      frozenMessagesRef.current = null;
      return reversed;
    }
    const headIndex = reversed.findIndex((message) => message.id === historyHeadId);
    if (headIndex < 0) return reversed;
    const visible = reversed.slice(headIndex);
    const previous = frozenMessagesRef.current;
    if (previous?.length === visible.length && previous.every((message, index) => message === visible[index])) {
      return previous;
    }
    frozenMessagesRef.current = visible;
    return visible;
  }, [messages, historyHeadId]);
  const showOldMessagesBanner = isScrollingOld || Boolean(historyHeadId && messages[messages.length - 1]?.id !== historyHeadId);
  const renderedMessages = useMemo<(Message | PendingChannelMessage)[]>(
    () => historyHeadId ? displayMessages : [[...pendingMessages].reverse(), displayMessages].flat(),
    [displayMessages, historyHeadId, pendingMessages],
  );

  const typingText =
    typingUsers.length === 0
      ? null
      : typingUsers.length === 1
        ? `${typingUsers[0]} is typing…`
        : typingUsers.length >= 4
          ? 'Multiple users are typing...'
          : `${typingUsers.slice(0, 2).join(', ')} are typing…`;
  const singleTypingUser = useMemo(() => {
    if (typingUsers.length !== 1) return null;
    const typingName = typingUsers[0];
    return onlineMembers.find((m) =>
      m.username === typingName || m.displayName === typingName,
    ) ?? null;
  }, [typingUsers, onlineMembers]);

  const pinnedMessageIds = useMemo(() => new Set(pinnedMessages.map((p) => p.id)), [pinnedMessages]);
  const selfUserId = selfUser?.id;

  const renderItem = useCallback(
    ({ item, index }: { item: Message | PendingChannelMessage; index: number }) => {
      if (isPendingChannelMessage(item)) {
        return (
          <View style={[styles.pendingMessage, { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft }]}>
            <Text variant="caption" color={theme.colors.text3} style={{ fontWeight: '600', marginBottom: 4 }}>
              {item.status === 'awaiting' ? 'Awaiting arrival completion' : 'Arrival unconfirmed — check this channel before retrying'}
            </Text>
            {item.content ? <Text variant="body" color={theme.colors.text3}>{item.content}</Text> : null}
            {item.attachmentCount > 0 ? <Text variant="caption" color={theme.colors.text3}>📎 {item.attachmentCount} attachment{item.attachmentCount === 1 ? '' : 's'}</Text> : null}
          </View>
        );
      }
      const next = renderedMessages[index + 1] ?? null;
      const prev = next && !isPendingChannelMessage(next) ? next : null;
      const hiddenKeys = new Set([...(locallyHiddenSafetyKeys[item.id] ?? []), ...safetyHiddenArtifactKeys(item.safety_artifacts)]);
      const visibleItem = hiddenKeys.size ? {
        ...item,
        content: hideReportedLinks(item.content, hiddenKeys),
        attachments: hideReportedAttachments(item.attachments, hiddenKeys),
      } : item;
      return (
        <SwipeableMessageRow
          onReply={() => setReplyToMessage(item)}
          onSwipeLeft={() => setChannelsSheetOpen(true)}
        >
          <ChannelMessageRow
            message={visibleItem}
            prevMessage={prev}
            selfUserId={selfUserId}
            avatarBaseUrl={channelServerUrl}
            serverUrl={channelServerUrl}
            expressionLookup={expressionLookup}
            isPinned={pinnedMessageIds.has(item.id)}
            onAvatarPress={handleAvatarPress}
            onMessageLongPress={handleMessageLongPress}
            onToggleReaction={canReact ? handleToggleReaction : undefined}
          onOpenReactions={handleOpenReactions}
          />
        </SwipeableMessageRow>
      );
    },
    [renderedMessages, selfUserId, channelServerUrl, expressionLookup, pinnedMessageIds, handleAvatarPress, handleMessageLongPress, handleToggleReaction, canReact, setChannelsSheetOpen, locallyHiddenSafetyKeys, theme.colors.bgElev2, theme.colors.lineSoft, theme.colors.text3],
  );


  const showEncryptedBadge =
    Boolean(serverInfo?.secureMode?.enabled && serverInfo?.secureMode?.locked) ||
    secureModeLockedFallback;
  const serverUrlForRoleIcons = useMemo(() => {
    const base = (server?.url ?? channelServerUrl ?? null);
    return base ? base.replace(/\/$/, '') : null;
  }, [server?.url, channelServerUrl]);
  const visibleMemberIds = useVisibleChannelMemberIds(channelId, presenceAllMembers.length);
  const roleGroups = useMemo(
    () => groupMembersByRole(
      serverId
        ? filterMembersByVisibleIds(buildMemberList(presenceAllMembers, presenceOnlineUsers), visibleMemberIds)
        : [],
    ),
    [presenceAllMembers, presenceOnlineUsers, serverId, visibleMemberIds],
  );

  useEffect(() => {
    const now = Date.now();
    if (now - lastSnapshotLogAtRef.current < 1000) return;
    lastSnapshotLogAtRef.current = now;
    debugLog('ChannelScreen', 'selector-snapshot', {
      serverId,
      channelId,
      activeServerId,
      channelFound: Boolean(channel),
      channelsCount: channels.length,
      categoriesCount: categories.length,
      messagesCount: messages.length,
      loading,
      loadingOlder,
      hasMore,
      earliestId,
    });
  }, [
    serverId,
    channelId,
    activeServerId,
    channel,
    channels.length,
    categories.length,
    messages.length,
    loading,
    loadingOlder,
    hasMore,
    earliestId,
  ]);

  const openThreadsPanel = useCallback(() => {
    debugTap('ChannelScreen', 'open-threads', { channelId, isTablet });
    setThreadsLoading(true);
    if (isTablet) {
      setTabletRightPaneMode('threads');
      setTabletMembersVisible(true);
    } else {
      setThreadsOpen(true);
    }
    void import('@/lib/api').then(({ createApi }) =>
      createApi()
        .get<Array<{ id: string; name: string; created_at: number }>>('/api/threads', { params: { channelId } })
        .then((res) => setThreads(res.data ?? []))
        .catch(() => {})
        .finally(() => setThreadsLoading(false)),
    );
  }, [channelId, isTablet]);

  const openPinsPanel = useCallback(() => {
    debugTap('ChannelScreen', 'open-pins', { channelId, isTablet });
    void fetchPins(channelId);
    if (isTablet) {
      setTabletRightPaneMode('pins');
      setTabletMembersVisible(true);
    } else {
      setPinsOpen(true);
    }
  }, [channelId, fetchPins, isTablet]);

  useEffect(() => {
    let cancelled = false;
    const base = channelServerUrl?.replace(/\/+$/, '');
    if (!base) {
      setSecureModeLockedFallback(false);
      return () => {
        cancelled = true;
      };
    }
    void axios
      .get<{ secureMode?: { enabled?: boolean; locked?: boolean } }>(`${base}/api/server`, {
        headers: { 'X-CatRealm-Client': 'mobile' },
        timeout: 10000,
      })
      .then((res) => {
        if (cancelled) return;
        const mode = res.data?.secureMode;
        setSecureModeLockedFallback(Boolean(mode?.enabled && mode?.locked));
      })
      .catch(() => {
        if (!cancelled) setSecureModeLockedFallback(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channelServerUrl]);

  if (realmChannelSyncPending === serverId || realmChannelSyncFailed === serverId) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.bgApp, paddingTop: insets.top, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}>
        <Text variant="body" color={theme.colors.text3}>
          {realmChannelSyncFailed === serverId
            ? t('chat.realmChannelsVerifyFailed')
            : t('chat.realmChannelsChecking')}
        </Text>
        {realmChannelSyncFailed === serverId ? (
          <Pressable onPress={() => void useServerStore.getState().setActiveServer(serverId)}>
            <Text color={theme.colors.accent}>{t('joinServers.retry')}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgApp, paddingTop: insets.top }}>
      {!isTablet && (
        <View
          style={[
            styles.header,
            {
              borderBottomColor: theme.colors.lineSoft,
              ...topBarPadding,
              paddingVertical: theme.spacing.sm,
              gap: theme.spacing.xs,
            },
          ]}
        >
          <Pressable
            haptic
            onPress={() => setChannelsSheetOpen(true)}
            style={[styles.channelTitle, { paddingLeft: theme.spacing.xs }]}
          >
            {/* No hamburger: the title itself opens the channel list. */}
            {channel ? <ChannelIcon type={channel.type} size={18} color={theme.colors.text3} /> : <Hash size={18} color={theme.colors.text3} />}
            <Text variant="subtitle" style={{ flex: 1 }} numberOfLines={1}>
              {channel?.name ?? channelId}
            </Text>
          </Pressable>
          {showEncryptedBadge && (
            <Pressable
              haptic
              accessibilityRole="button"
              accessibilityLabel={t('secureServer.title')}
              onPress={() => setSecureInfoOpen(true)}
              style={styles.encryptedBadgeHit}
            >
              {/* Pressable keeps the 44pt hit area; the pill inside stays badge-sized. */}
              <View style={[styles.encryptedBadge, { backgroundColor: theme.colors.accent + '22', borderColor: theme.colors.accent + '66' }]}>
                <Text variant="caption" style={{ color: theme.colors.accent, fontWeight: '700' }}>
                  🔒 {t('common.encrypted')}
                </Text>
              </View>
            </Pressable>
          )}
          {/* Trackers and boards have no search, threads, pins or member list, so no menu. */}
          {!isWorkChannel ? (
            <View style={styles.headerActions}>
              <IconBtn
                icon={EllipsisVertical}
                accessibilityLabel={t('common.moreOptions', { defaultValue: 'More options' })}
                onPress={() => setHeaderMenuOpen(true)}
              />
            </View>
          ) : null}
        </View>
      )}
      <SecureServerInfoModal open={secureInfoOpen} onClose={() => setSecureInfoOpen(false)} />
      {!isTablet && !isWorkChannel && (
        <ActionMenuSheet
          open={headerMenuOpen}
          onClose={() => setHeaderMenuOpen(false)}
          items={[
            { key: 'search', label: t('server.searchAccessibility'), icon: Search, onPress: () => setSearchOpen(true) },
            { key: 'threads', label: t('server.threadsAccessibility'), icon: MessageSquareText, onPress: openThreadsPanel },
            { key: 'pins', label: t('server.pinnedAccessibility'), icon: Pin, onPress: openPinsPanel },
            { key: 'members', label: t('server.membersAccessibility'), icon: Users, onPress: () => setMembersSheetOpen(true) },
          ]}
        />
      )}

      <View style={{ flex: 1, overflow: 'hidden', flexDirection: isTablet ? 'row' : 'column' }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top : 0}
        enabled={isTablet}
      >
      <Animated.View style={[{ flex: 1 }, kbStyle]}>
        {isTablet && channel?.type === 'voice' ? (
          <VoiceChannelContent
            channelId={channelId}
            serverId={serverId}
            bottomInset={insets.bottom}
            showHeader={false}
          />
        ) : (
          <>
            {isTablet && (
              <View
                style={[
                  styles.header,
                  {
                    borderBottomColor: theme.colors.lineSoft,
                    ...topBarPadding,
                    paddingVertical: theme.spacing.sm,
                    gap: theme.spacing.xs,
                    minHeight: 64,
                  },
                ]}
              >
                <View style={styles.headerSideSpacer} />
                <View style={styles.headerCenterTitle} pointerEvents="box-none">
                  {channel ? <ChannelIcon type={channel.type} size={18} color={theme.colors.text3} /> : <Hash size={18} color={theme.colors.text3} />}
                  <Text variant="subtitle" numberOfLines={1} style={{ textAlign: 'center' }}>
                    {channel?.name ?? channelId}
                  </Text>
                  {showEncryptedBadge && (
                    <Pressable
                      haptic
                      accessibilityRole="button"
                      accessibilityLabel={t('secureServer.title')}
                      onPress={() => setSecureInfoOpen(true)}
                      style={styles.encryptedBadgeHit}
                    >
                      <View style={[styles.encryptedBadge, { backgroundColor: theme.colors.accent + '22', borderColor: theme.colors.accent + '66' }]}>
                        <Text variant="caption" style={{ color: theme.colors.accent, fontWeight: '700' }}>
                          🔒 {t('common.encrypted')}
                        </Text>
                      </View>
                    </Pressable>
                  )}
                </View>
                <View style={styles.headerActions}>
                  {!isWorkChannel ? (
                    <>
                      <IconBtn
                        icon={Search}
                        accessibilityLabel={t('server.searchAccessibility')}
                        onPress={() => setSearchOpen(true)}
                      />
                      <IconBtn
                        icon={MessageSquareText}
                        accessibilityLabel={t('server.threadsAccessibility')}
                        onPress={openThreadsPanel}
                      />
                      <IconBtn
                        icon={Pin}
                        accessibilityLabel={t('server.pinnedAccessibility')}
                        onPress={openPinsPanel}
                      />
                    </>
                  ) : null}
                  {!isWorkChannel ? (
                    <IconBtn
                      icon={Users}
                      accessibilityLabel={tabletMembersVisible && tabletRightPaneMode === 'members' ? t('server.hideRightPanel') : t('server.showMembers')}
                      onPress={() => {
                        if (tabletMembersVisible && tabletRightPaneMode === 'members') {
                          setTabletMembersVisible(false);
                          return;
                        }
                        setTabletRightPaneMode('members');
                        setTabletMembersVisible(true);
                      }}
                    />
                  ) : null}
                </View>
              </View>
            )}
            {channel?.type === 'rules' ? (
              <ServerRulesView
                serverUrl={channelServerUrl}
                serverToken={server?.token}
                serverName={server?.name ?? ''}
                serverIcon={server?.iconUrl}
              />
            ) : channel?.type === 'tracker' ? (
              <SwipeSidebarContainer onOpenSidebar={() => setChannelsSheetOpen(true)} disabled={isTablet}>
                <View style={{ flex: 1, paddingBottom: insets.bottom }}>
                  <TrackerChannelView key={channel.id} channel={channel} serverUrl={channelServerUrl} />
                </View>
              </SwipeSidebarContainer>
            ) : channel?.type === 'board' ? (
              <SwipeSidebarContainer onOpenSidebar={() => setChannelsSheetOpen(true)}
                disabled={isTablet || (boardSwipePosition?.channelId === channel.id && !boardSwipePosition.atLeftEdge)}>
                <View style={{ flex: 1, paddingBottom: insets.bottom }}>
                  <BoardChannelView key={channel.id} channel={channel} serverUrl={channelServerUrl}
                    onHorizontalScrollEnd={(atLeftEdge) => setBoardSwipePosition({ channelId: channel.id, atLeftEdge })} />
                </View>
              </SwipeSidebarContainer>
            ) : channel?.type === 'forum' ? (
              <SwipeSidebarContainer onOpenSidebar={() => setChannelsSheetOpen(true)} disabled={isTablet}>
                <ForumChannelView
                  channel={channel}
                  serverId={serverId ?? ''}
                  serverUrl={channelServerUrl}
                  selfId={selfUser?.id}
                  canCreatePost={Boolean(isRealmOwner || hasChannelPermission(selfUser?.permissions, channel.effective_permissions, PERMISSIONS.CREATE_POST_IN_FORUMS))}
                  canManage={Boolean(isRealmOwner || hasChannelPermission(selfUser?.permissions, channel.effective_permissions, PERMISSIONS.MANAGE_POSTS))}
                />
              </SwipeSidebarContainer>
            ) : (
              <>
            {/* Message list (inverted so newest is at bottom) */}
            <View style={{ flex: 1 }}>
            <SwipeSidebarContainer onOpenSidebar={() => setChannelsSheetOpen(true)} disabled={isTablet}>
            <ServerMentionProvider serverId={serverId ?? ''} serverUrl={channelServerUrl} token={server?.token}>
            <FlatList
              ref={flatListRef}
              data={renderedMessages}
              keyExtractor={(item) => item.id}
              renderItem={renderItem}
              inverted
              // Preserve the visible row when an older history page loads.
              maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 50 }}
              onScroll={handleScroll}
              scrollEventThrottle={16}
              onEndReached={handleLoadMore}
              onEndReachedThreshold={0.35}
              removeClippedSubviews={Platform.OS === 'android'}
              windowSize={3}
              initialNumToRender={8}
              maxToRenderPerBatch={6}
              updateCellsBatchingPeriod={50}
              ListFooterComponent={loadingOlder ? <ActivityIndicator color={theme.colors.accent} style={{ marginVertical: 10 }} /> : null}
              ListEmptyComponent={
                loading ? (
                  <View style={{ paddingVertical: 24 }}>
                    <ActivityIndicator color={theme.colors.accent} />
                  </View>
                ) : (
                  <Text variant="bodySmall" color={theme.colors.text3} style={{ textAlign: 'center', paddingVertical: 24 }}>
                    No messages yet.
                  </Text>
                )
              }
              contentContainerStyle={{ paddingHorizontal: theme.spacing.md, paddingTop: 6, paddingBottom: 10 }}
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => { dismissKeyboard(); setRgbFlowScrolling(true); }}
              // Tapping the conversation closes the keyboard, as in other chat apps.
              onTouchStart={dismissKeyboard}
              onMomentumScrollBegin={() => setRgbFlowScrolling(true)}
              onMomentumScrollEnd={() => setRgbFlowScrolling(false)}
              onScrollEndDrag={() => setRgbFlowScrolling(false)}
            />
            </ServerMentionProvider>
            </SwipeSidebarContainer>
              <View pointerEvents="box-none" style={styles.messageListOverlays}>
                <AnimatedTypingBar visible={Boolean(typingText)} style={[styles.typingBar, { backgroundColor: theme.colors.bgElev1, borderTopColor: theme.colors.lineSoft }]}>
                  {singleTypingUser ? (
                    <Avatar
                      username={singleTypingUser.displayName ?? singleTypingUser.username}
                      uri={singleTypingUser.avatar ?? null}
                      baseUrl={channelServerUrl ?? undefined}
                      size={20}
                      showStatus={false}
                    />
                  ) : null}
                  <Text variant="caption" color={theme.colors.text3} numberOfLines={1}>{typingText}</Text>
                </AnimatedTypingBar>
              {showOldMessagesBanner && (
              <View style={[styles.oldMessagesBanner, { backgroundColor: theme.colors.bgElev1, borderTopColor: theme.colors.lineSoft }]}>
                <Text variant="caption" color={theme.colors.text3} style={{ flex: 1 }}>
                  You're viewing old messages
                </Text>
                <TouchableOpacity onPress={handleWarpToCurrent} style={[styles.warpBtn, { backgroundColor: theme.colors.accent }]}>
                  <Text variant="caption" style={{ color: '#fff', fontWeight: '600' }}>
                    Warp To Current
                  </Text>
                </TouchableOpacity>
              </View>
              )}
              </View>
            </View>

        {replyToMessage && (
          <View style={[styles.replyBar, { backgroundColor: theme.colors.bgElev1, borderTopColor: theme.colors.lineSoft }]}>
            <CornerUpLeft color={theme.colors.accent} size={14} />
            <Text variant="caption" color={theme.colors.text3} style={{ flex: 1 }} numberOfLines={1}>
              <Text variant="caption" color={theme.colors.accent}>{replyToMessage.display_name ?? replyToMessage.username}</Text>
              {'  '}{replyToMessage.content}
            </Text>
            <RNPressable onPress={() => setReplyToMessage(null)} style={{ padding: 4 }}>
              <X color={theme.colors.text3} size={14} />
            </RNPressable>
          </View>
        )}
            <MobileComposer
              value={draft}
              onChangeText={handleChangeText}
              placeholder={channel?.type === 'media' ? 'Media-only channel' : `Message #${channel?.name ?? channelId}`}
              onSend={handleSend}
              disabled={sendInFlight}
              allowText={channel?.type !== 'media'}
              bottomInset={composerBottom}
              expressionLookup={expressionLookup}
              serverUrl={channelServerUrl}
              channelId={channelId}
              botCommandsEnabled={channel?.type !== 'media'}
              mentionsEnabled
              canUseExternalEmotes={canUseExternalEmotes}
              canUseExternalStickers={canUseExternalStickers}
              voiceMessages
            />
              </>
            )}
          </>
        )}
      </Animated.View>
      </KeyboardAvoidingView>
      {isTablet && tabletMembersVisible && !rightPaneDocked && (
        <RNPressable
          style={[StyleSheet.absoluteFill, styles.tabletRightPaneScrim]}
          accessibilityRole="button"
          accessibilityLabel={t('server.hideRightPanel')}
          onPress={() => setTabletMembersVisible(false)}
        />
      )}
      {isTablet && paneMounted && (
        <Animated.View
          pointerEvents={tabletMembersVisible ? 'auto' : 'none'}
          style={[
            rightPaneDocked ? styles.tabletRightPaneDock : styles.tabletRightPaneOverlay,
            !paneLaidOut && styles.tabletRightPaneHidden,
            paneSlideStyle,
          ]}
        >
          <View
            style={[
              styles.tabletRightPane,
              {
                backgroundColor: theme.colors.bgSidebar,
                borderLeftColor: theme.colors.lineSoft,
              },
            ]}
          >
          {/* The pane meets the right edge, so its close button steps clear of a side status area. */}
          <View style={[styles.tabletRightPaneHeader, { paddingRight: insets.right }]}>
            <Text variant="subtitle" style={styles.tabletPaneTitle}>
              {tabletRightPaneMode === 'members' ? t('chat.members') : tabletRightPaneMode === 'threads' ? t('chat.threads') : t('chat.pinnedMessages')}
            </Text>
            <IconBtn
              icon={X}
              accessibilityLabel={t('server.hideRightPanel')}
              onPress={() => setTabletMembersVisible(false)}
            />
          </View>
          {tabletRightPaneMode === 'members' && (
            <>
              <FlatList
                data={roleGroups}
                keyExtractor={(g) => g.key}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={paneListStyle}
                renderItem={({ item: group }) => {
                  const iconUrl = resolveRoleIconUrl(group.roleIcon, serverUrlForRoleIcons);
                  return (
                    <View style={{ marginBottom: 10 }}>
                      <View style={styles.tabletRoleHeader}>
                        {iconUrl ? (
                          <Image source={{ uri: iconUrl }} style={styles.tabletRoleIcon} resizeMode="contain" />
                        ) : null}
                        <Text
                          variant="caption"
                          color={theme.colors.text3}
                          style={{ textTransform: 'uppercase', letterSpacing: 0.7 }}
                        >
                          {group.label} — {group.users.length}
                        </Text>
                      </View>
                      {group.users.map((member) => (
                        <TabletMemberRow
                          key={member.id}
                          member={member}
                          theme={theme}
                          channelServerUrl={channelServerUrl}
                        />
                      ))}
                    </View>
                  );
                }}
              />
            </>
          )}
          {tabletRightPaneMode === 'threads' && (
            threadsLoading ? (
              <View style={{ padding: 24, alignItems: 'center' }}>
                <ActivityIndicator color={theme.colors.accent} />
              </View>
            ) : threads.length === 0 ? (
              <View style={{ padding: 8 }}>
                <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.noThreads')}</Text>
              </View>
            ) : (
              <FlatList
                data={threads}
                keyExtractor={(t) => t.id}
                contentContainerStyle={paneListStyle}
                renderItem={({ item }) => (
                  <Pressable
                    haptic
                    onPress={() => {
                      router.push({
                        pathname: '/server/[serverId]/threads/[channelId]',
                        params: { serverId, channelId: item.id, parentChannelId: channelId, title: item.name },
                      });
                    }}
                    style={{ paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.lineSoft }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <MessageSquareText size={14} color={theme.colors.text3} />
                      <Text variant="body" color={theme.colors.text} style={{ flex: 1 }} numberOfLines={1}>{item.name}</Text>
                    </View>
                  </Pressable>
                )}
              />
            )
          )}
          {tabletRightPaneMode === 'pins' && (
            pinnedMessages.length === 0 ? (
              <View style={{ padding: 8 }}>
                <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.noPinnedMessages')}</Text>
              </View>
            ) : (
              <FlatList
                data={pinnedMessages}
                keyExtractor={(m) => m.id}
                contentContainerStyle={paneListStyle}
                renderItem={({ item }) => (
                  <View style={{ paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.lineSoft }}>
                    <Text variant="caption" color={theme.colors.accent} style={{ marginBottom: 2 }}>{item.username}</Text>
                    <Text variant="body" color={theme.colors.text} numberOfLines={3}>{item.content}</Text>
                  </View>
                )}
              />
            )
          )}
          </View>
        </Animated.View>
      )}
      </View>

      <MessageActionSheet
        open={Boolean(activeMessage)}
        onClose={() => setActiveMessage(null)}
        expressionLookup={expressionLookup}
        serverUrl={channelServerUrl}
        canReact={canReact}
        canUseExternalEmotes={canUseExternalEmotes}
        canUseExternalStickers={canUseExternalStickers}
        initialEditText={activeMessage?.content ?? ''}
        translationMessageId={activeMessage?.id}
        translationText={activeMessage?.content}
        reactions={activeMessage?.reactions}
        onViewReactions={() => {
          if (!activeMessage) return;
          const current = activeMessage;
          setActiveMessage(null);
          setReactionsSheetState({ open: true, reactions: current.reactions ?? null, initialEmoji: null });
        }}
        canEdit={Boolean(
          activeMessage && (
            activeMessage.user_id === selfUser?.id ||
            hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.MANAGE_MESSAGES)
          )
        )}
        canPin={hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.PIN_MESSAGES)}
        canDelete={Boolean(
          activeMessage && (
            activeMessage.user_id === selfUser?.id ||
            hasChannelPermission(selfUser?.permissions, channel?.effective_permissions, PERMISSIONS.MANAGE_MESSAGES)
          )
        )}
        onReact={(emoji) => {
          if (!activeMessage || !canReact) return;
          handleToggleReaction(activeMessage.id, emoji);
          setActiveMessage(null);
        }}
        onEdit={(nextText) => {
          if (!activeMessage) return;
          requestEdit(activeMessage.id, nextText, channelServerUrl ?? undefined);
        }}
        onReply={() => {
          if (!activeMessage) return;
          setReplyToMessage(activeMessage);
          setActiveMessage(null);
        }}
        onCopy={() => {
          if (!activeMessage) return;
          void Share.share({ message: activeMessage.content });
          setActiveMessage(null);
        }}
        onCreateThread={channel?.type !== 'forum' ? () => {
          if (!activeMessage) return;
          createThreadMessageRef.current = activeMessage;
          setCreateThreadName('');
          setCreateThreadOpen(true);
          setActiveMessage(null);
        } : undefined}
        isPinned={Boolean(activeMessage && pinnedMessages.some((m) => m.id === activeMessage.id))}
        onPin={() => {
          if (!activeMessage) return;
          const isPinned = pinnedMessages.some((m) => m.id === activeMessage.id);
          if (isPinned) {
            void unpinMessage(channelId, activeMessage.id);
          } else {
            void pinMessage(channelId, activeMessage.id);
          }
          setActiveMessage(null);
        }}
        onDelete={() => {
          if (!activeMessage) return;
          requestDelete(activeMessage.id, activeMessage.channel_id, channelServerUrl ?? undefined);
        }}
        onReport={activeMessage && activeMessage.user_id !== selfUser?.id && reportableSafetyArtifacts(activeMessage.content, activeMessage.attachments).length ? () => {
          const message = activeMessage;
          setActiveMessage(null);
          setSafetyReportTarget({
            scopeKind: 'realm',
            scopeId: message.channel_id,
            messageId: message.id,
            senderLabel: message.display_name || message.username,
            messageText: message.content,
            attachments: message.attachments,
          });
        } : undefined}
      />

      <SafetyReportSheet
        realm
        target={safetyReportTarget}
        onClose={() => setSafetyReportTarget(null)}
        onSubmitted={(messageId, artifactKey) => {
          setLocallyHiddenSafetyKeys((current) => ({ ...current, [messageId]: [...new Set([...(current[messageId] ?? []), artifactKey])] }));
          void fetchMessages(channelId);
        }}
      />

      <MessageReactionsSheet
        open={reactionsSheetState.open}
        onClose={() => setReactionsSheetState({ open: false, reactions: null, initialEmoji: null })}
        reactions={reactionsSheetState.reactions}
        serverUrl={channelServerUrl}
        initialEmoji={reactionsSheetState.initialEmoji}
      />

      {/* Threads sheet */}
      <Sheet open={!isTablet && threadsOpen} onClose={() => setThreadsOpen(false)} maxHeightFraction={0.7}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Text variant="subtitle">{t('chat.threads')}</Text>
        </View>
        {threadsLoading ? (
          <View style={{ padding: 24, alignItems: 'center' }}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : threads.length === 0 ? (
          <View style={{ padding: 16 }}>
            <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.noThreads')}</Text>
          </View>
        ) : (
          <FlatList
            data={threads}
            keyExtractor={(t) => t.id}
            contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 16 }}
            renderItem={({ item }) => (
              <Pressable
                haptic
                onPress={() => {
                  setThreadsOpen(false);
                  router.push({
                    pathname: '/server/[serverId]/threads/[channelId]',
                    params: { serverId, channelId: item.id, parentChannelId: channelId, title: item.name },
                  });
                }}
                style={{ paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.lineSoft }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <MessageSquareText size={14} color={theme.colors.text3} />
                  <Text variant="body" color={theme.colors.text} style={{ flex: 1 }} numberOfLines={1}>{item.name}</Text>
                </View>
              </Pressable>
            )}
          />
        )}
      </Sheet>

      {/* Pinned messages sheet */}
      <Sheet open={!isTablet && pinsOpen} onClose={() => setPinsOpen(false)} maxHeightFraction={0.7}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Text variant="subtitle">{t('chat.pinnedMessages')}</Text>
        </View>
        {pinnedMessages.length === 0 ? (
          <View style={{ padding: 16 }}>
            <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.noPinnedMessages')}</Text>
          </View>
        ) : (
          <FlatList
            data={pinnedMessages}
            keyExtractor={(m) => m.id}
            contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 16 }}
            renderItem={({ item }) => (
              <View style={{ paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.lineSoft }}>
                <Text variant="caption" color={theme.colors.accent} style={{ marginBottom: 2 }}>{item.username}</Text>
                <Text variant="body" color={theme.colors.text} numberOfLines={3}>{item.content}</Text>
              </View>
            )}
          />
        )}
      </Sheet>

      {/* Create thread sheet */}
      <Sheet open={createThreadOpen} onClose={() => setCreateThreadOpen(false)} maxHeightFraction={0.42}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 12 }}>
          <Text variant="subtitle">{t('chat.createThreadTitle')}</Text>
          <TextInput
            value={createThreadName}
            onChangeText={setCreateThreadName}
            placeholder={t('chat.threadNamePlaceholder')}
            placeholderTextColor={theme.colors.text3}
            maxLength={80}
            style={{
              backgroundColor: theme.colors.bgElev2,
              color: theme.colors.text,
              borderRadius: theme.radius.md,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 15,
            }}
          />
          <Pressable
            haptic
            disabled={!createThreadName.trim() || createThreadLoading}
            onPress={() => {
              const msg = createThreadMessageRef.current;
              if (!msg || !createThreadName.trim()) return;
              setCreateThreadLoading(true);
              void import('@/lib/api').then(({ createApi }) =>
                createApi()
                  .post<{ id: string; name: string }>('/api/threads', {
                    channelId,
                    messageId: msg.id,
                    name: createThreadName.trim(),
                  })
                  .then((res) => {
                    setCreateThreadOpen(false);
                    router.push({
                      pathname: '/server/[serverId]/threads/[channelId]',
                      params: { serverId, channelId: res.data.id, parentChannelId: channelId, title: res.data.name },
                    });
                  })
                  .catch(() => Alert.alert(t('common.error'), t('chat.threadCreateFailed')))
                  .finally(() => setCreateThreadLoading(false)),
              );
            }}
            style={[{ backgroundColor: theme.colors.accent, borderRadius: theme.radius.md, paddingVertical: 12, alignItems: 'center' }]}
          >
            {createThreadLoading
              ? <ActivityIndicator color={theme.colors.textOnAccent} />
              : <Text variant="body" color={theme.colors.textOnAccent}>{t('chat.createThreadBtn')}</Text>}
          </Pressable>
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
  },
  channelTitle: {
    flex: 1,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  headerSideSpacer: {
    width: 44,
    height: 40,
  },
  headerCenterTitle: {
    position: 'absolute',
    left: 12,
    right: 260,
    top: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 6,
  },
  headerActions: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  encryptedBadgeHit: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  encryptedBadge: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginLeft: 4,
  },
  roleIconWrap: {
    marginRight: 4,
  },
  oldMessagesBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  messageListOverlays: {
    zIndex: 1,
  },
  pendingMessage: {
    marginHorizontal: 12,
    marginVertical: 6,
    marginLeft: 52,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    opacity: 0.8,
  },
  typingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  warpBtn: {
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tabletRightPaneDock: {
    // Clips the fixed-width column while the dock's width animates; the column hugs the right edge.
    overflow: 'hidden',
    alignItems: 'flex-end',
  },
  tabletRightPane: {
    flex: 1,
    width: TABLET_RIGHT_PANE_WIDTH,
    borderLeftWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  tabletRightPaneOverlay: {
    width: TABLET_RIGHT_PANE_WIDTH,
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 16,
    shadowOffset: { width: -4, height: 0 },
  },
  tabletRightPaneHidden: {
    display: 'none',
  },
  tabletRightPaneScrim: {
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  tabletPaneTitle: {
    marginBottom: 8,
    marginTop: 10,
  },
  tabletMemberRow: {
    minHeight: 40,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tabletMemberRowOffline: {
    opacity: 0.5,
  },
  tabletMemberName: {
    fontSize: 14,
    fontWeight: '600',
  },
  tabletRightPaneHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  tabletRoleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  tabletRoleIcon: {
    width: 14,
    height: 14,
  },
  tabletMemberSubtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  tabletActivityIcon: {
    width: 12,
    height: 12,
    borderRadius: 2,
  },
});
