/**
 * DM screen — 1:1 direct message chat. Layout matches the server channel screen:
 * avatar left, username + timestamp header, flat message body, grouped consecutive messages.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, FlatList, Image, StyleSheet, ActivityIndicator, Alert, KeyboardAvoidingView, Platform, TouchableOpacity, Share, Animated as RNAnimated, Dimensions, Modal, ScrollView } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useComposerKeyboardInset } from '@/hooks/useComposerKeyboardInset';
import { dismissKeyboard } from '@/lib/dismissKeyboard';
import { SafeAreaView } from '@/components/SafeAreaView';
import { useFocusEffect, useIsFocused } from "expo-router/react-navigation";
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Bell, BellOff, Check, CornerUpLeft, EllipsisVertical, Lock, LockOpen, Pin, Search, ShieldAlert, Phone, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/theme';
import { Text, IconBtn, Avatar, MobileComposer, Pressable, MarkdownText, TranslatableMarkdownText, MessageActionSheet, MessageReactionsSheet, SafetyReportSheet, type SafetyReportTarget, Sheet, DMSearchSheet, SwipeableMessageRow, SwipeSidebarContainer } from '@/components';
import { AUTH_BASE } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { useDMStore, type DMPinnedEntry } from '@/stores/dmStore';
import { useAuthStore } from '@/stores/authStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useExpressionLookup, resolveEmoteFromCache, type ExpressionLookup } from '@/lib/expressionCache';
import { buildDmContextText, dmContextPreviewText, parseDmContextText } from '@/lib/dmContext';
import type { ComposerSendOptions, LocalComposerAttachment } from '@/components/MobileComposer';
import { usePushSettingsStore } from '@/stores/pushSettingsStore';
import { useCallStore } from '@/stores/callStore';
import { fetchDMKeyManifest, deriveDMEncryptionState, areAllKeyHoldersBlocked, getConversationSecretForSend, loadConversationSecretForCurrentDevice, retryCurrentDeviceDMKey, type DMEncryptionState } from '@/lib/dmKeyStore';
import { useDeviceLayout } from '@/hooks/useDeviceLayout';
import { getLocalDeviceId } from '@/lib/deviceIdentity';
import type { DMConversation, DMMessage, Reaction } from '@/types';
import { formatMessageTimestamp } from '@/utils/formatTime';
import { centralScope, realmScope } from '@/lib/imageCache';
import { DMRequestBanner } from '@/components/DMRequestBanner';
import { canSendDM } from '@/lib/dmRequests';
import { useBlockedUsersStore } from '@/stores/blockedUsersStore';
import { DMKeyRecoveryPanel } from '@/components/DMKeyRecoveryPanel';
import { DMV3UpgradeBanner } from '@/components/DMV3UpgradeBanner';
import { SecureDMAttachments } from '@/components/SecureDMAttachments';
import { hideReportedAttachments, hideReportedLinks, reportableSafetyArtifacts, safetyHiddenArtifactKeys } from '@/lib/safetyReporting';
import { useTopBarPadding } from '@/hooks/useTopBarPadding';
import { AnimatedTypingBar } from '@/components/AnimatedTypingBar';

const EMPTY_DM_MESSAGES: DMMessage[] = [];
const EMPTY_DM_PINS: DMPinnedEntry[] = [];
const EMPTY_TYPING_USERS: string[] = [];
const GROUP_THRESHOLD_MS = 5 * 60 * 1000;
const dmChatEntrance = FadeIn.duration(160);

type PendingDMMessage = {
  id: string;
  text: string;
  serverText: string;
  startedAt: number;
  knownMessageIds: string[];
  attachmentNames: string[];
  status: 'awaiting' | 'unconfirmed';
  localPending: true;
};

function isPendingDMMessage(message: DMMessage | PendingDMMessage): message is PendingDMMessage {
  return 'localPending' in message;
}

function hasPendingMessageArrived(pending: PendingDMMessage, messages: DMMessage[], selfUserId: string): boolean {
  return messages.some((message) =>
    message.senderId === selfUserId &&
    !pending.knownMessageIds.includes(message.id) &&
    message.createdAt >= pending.startedAt - 2000 &&
    message.text === pending.serverText &&
    (message.attachments?.length ?? 0) === pending.attachmentNames.length,
  );
}

function isTransientDmKeyCheckFailure(cause: unknown): boolean {
  const error = cause as { code?: unknown; response?: { status?: unknown }; message?: unknown };
  const status = Number(error?.response?.status);
  if (Number.isFinite(status) && status >= 500) return true;
  if (typeof error?.code === 'string' && ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code)) return true;
  return typeof error?.message === 'string' && /network request failed|network error|timed out/i.test(error.message);
}

// ─── HighlightChaser ──────────────────────────────────────────────────────────
// A shimmer bar that sweeps left → right across the message row, giving the
// same "chasing light" feel as the emote-picker ring without the GPU cost of
// rotating a large gradient inside overflow:hidden (rotation forces an
// expensive off-screen compositing buffer on every frame; translateX does not).

const SCREEN_W = Dimensions.get('window').width;

const CHASER_COLORS: readonly [string, string, string, string] = [
  'transparent',
  'rgba(253,224,71,0.45)',
  'rgba(253,224,71,0.45)',
  'transparent',
];

function HighlightChaser({ active, bgColor: _bgColor }: { active: boolean; bgColor?: string }) {
  const progress = useRef(new RNAnimated.Value(0)).current;
  const opacity  = useRef(new RNAnimated.Value(0)).current;

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    progress.setValue(0);
    opacity.setValue(1);

    // 3 sweeps at 750 ms each = 2 250 ms, matches the 2 200 ms highlight reset
    const sweep = RNAnimated.loop(
      RNAnimated.timing(progress, { toValue: 1, duration: 750, useNativeDriver: true }),
      { iterations: 3 },
    );
    sweep.start();

    // Fade out after last sweep finishes
    const timer = setTimeout(() => {
      if (stopped) return;
      RNAnimated.timing(opacity, { toValue: 0, duration: 400, useNativeDriver: true }).start(() => {
        sweep.stop();
        progress.setValue(0);
      });
    }, 1850);

    return () => {
      stopped = true;
      clearTimeout(timer);
      sweep.stop();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const translateX = progress.interpolate({
    inputRange:  [0, 1],
    outputRange: [-SCREEN_W * 0.5, SCREEN_W * 1.5],
  });

  return (
    <RNAnimated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity, overflow: 'hidden' }]}
    >
      <RNAnimated.View
        style={[StyleSheet.absoluteFill, { transform: [{ translateX }] }]}
      >
        <LinearGradient
          colors={CHASER_COLORS}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={{ flex: 1 }}
        />
      </RNAnimated.View>
    </RNAnimated.View>
  );
}

// ─── Reaction emoji renderer ─────────────────────────────────────────────────
// Matches compact emote tokens: :server:name:, :name:, :name:ownerId:, etc.
const REACTION_TOKEN_RE = /^:(https?:\/\/[^\s:]+(?::\d{1,5})?):(?:sticker:)?([a-z0-9_-]{1,64})(?::([a-z0-9_-]{3,128}))?:|^:(?:sticker:)?([a-z0-9_-]{1,64})(?::([a-z0-9_-]{3,128}))?:/i;

function ReactionEmoji({ emoji, serverUrl }: { emoji: string; serverUrl?: string | null }) {
  const m = REACTION_TOKEN_RE.exec(emoji);
  if (m) {
    const tokenServerUrl = m[1] ?? null;
    const name = m[2] || m[4] || '';
    const ownerId = m[3] || m[5] || null;
    const url = resolveEmoteFromCache(name, false, serverUrl, tokenServerUrl, ownerId);
    if (url) {
      return <Image source={{ uri: url }} style={{ width: 18, height: 18 }} resizeMode="contain" />;
    }
    return <Text style={{ fontSize: 11 }}>:{name}:</Text>;
  }
  return <Text style={{ fontSize: 14 }}>{emoji}</Text>;
}

// ─── DMMessageRow ─────────────────────────────────────────────────────────────

interface DMMessageRowProps {
  message: DMMessage;
  prevMessage: DMMessage | null;
  selfUserId: string | undefined;
  selfUsername: string | undefined;
  selfAvatar: string | null | undefined;
  conversation: DMConversation | undefined;
  expressionLookup?: ExpressionLookup | null;
  serverUrl?: string | null;
  imageScope?: string;
  isVisible: boolean;
  isHighlighted: boolean;
  onMessageLongPress: (message: DMMessage, isSelf: boolean) => void;
  onOpenProfile: (userId: string) => void;
  onJumpToReply?: (previewText: string, authorLabel: string) => void;
  onToggleReaction?: (messageId: string, emoji: string) => void;
  onOpenReactions?: (message: DMMessage, emoji?: string) => void;
}

const DMMessageRow = memo(function DMMessageRow({
  message,
  prevMessage,
  selfUserId,
  selfUsername,
  selfAvatar,
  conversation,
  expressionLookup,
  serverUrl,
  imageScope,
  isVisible,
  isHighlighted,
  onMessageLongPress,
  onOpenProfile,
  onJumpToReply,
  onToggleReaction,
  onOpenReactions,
}: DMMessageRowProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const isSelf = message.senderId === selfUserId;
  const ctx = useMemo(() => parseDmContextText(message.text), [message.text]);

  const isOfficial = message.systemType === 'official_announcement';
  if (message.messageType === 'system' && !isOfficial) {
    const isE2EEUpgrade = message.systemType === 'dm_e2ee_upgraded' || message.systemType === 'dm_v1_history_deleted';
    return (
      <View style={[styles.systemRow]}>
        <Text style={{ fontSize: 13 }}>{isE2EEUpgrade ? '🔒' : '🛠'}</Text>
        <Text variant="caption" style={{ flex: 1, color: isE2EEUpgrade ? '#34d399' : '#EAB308' }}>
          {message.text}
        </Text>
      </View>
    );
  }

  const isGrouped =
    prevMessage !== null &&
    prevMessage.messageType !== 'system' &&
    prevMessage.senderId === message.senderId &&
    message.createdAt - prevMessage.createdAt < GROUP_THRESHOLD_MS;

  const username = isSelf
    ? (selfUsername ?? t('call.you'))
    : (conversation?.otherDisplayName ?? conversation?.otherUsername ?? '?');

  const avatarUri = isSelf ? (selfAvatar ?? null) : (conversation?.otherAvatar ?? null);
  const profileUserId = isOfficial ? null : (isSelf ? selfUserId : (conversation?.otherUserId ?? message.senderId));

  const timestamp = formatMessageTimestamp(message.createdAt);

  const rawBodyText = ctx ? ctx.bodyText : message.text;
  const officialTitle = typeof message.systemData?.title === 'string' ? message.systemData.title : 'Official announcement';
  const officialLink = typeof message.systemData?.linkUrl === 'string' ? message.systemData.linkUrl : null;
  const bodyText = isOfficial
    ? `# ${officialTitle}\n\n${rawBodyText}${officialLink ? `\n\n[Open official link](${officialLink})` : ''}`
    : rawBodyText;

  return (
    <View style={styles.msgRowWrap}>
      <HighlightChaser active={isHighlighted} bgColor={theme.colors.bgApp} />
      <Pressable minHit={0} onLongPress={isOfficial ? undefined : () => onMessageLongPress(message, isSelf)} style={[styles.msgRow, { paddingTop: isGrouped ? 2 : 12 }]}>
        {isGrouped ? (
          <View style={styles.avatarPlaceholder} />
        ) : (
          <Pressable
            haptic
            minHit={36}
            disabled={!profileUserId}
            onPress={() => { if (profileUserId) onOpenProfile(profileUserId); }}
            accessibilityRole="button"
            accessibilityLabel={t('chat.openProfile', { username })}
            style={styles.messageIdentityButton}
          >
            <Avatar username={username} uri={avatarUri} size={36} shape="square" />
          </Pressable>
        )}
        <View style={{ flex: 1 }}>
          {!isGrouped && (
            <View style={styles.msgMeta}>
              <Pressable
                haptic
                minHit={24}
                disabled={!profileUserId}
                onPress={() => { if (profileUserId) onOpenProfile(profileUserId); }}
                accessibilityRole="button"
                accessibilityLabel={t('chat.openProfile', { username })}
                style={styles.messageNameButton}
              >
                <Text variant="subtitle" numberOfLines={1}>
                  {isOfficial ? 'Official CatRealm ✓' : username}
                </Text>
              </Pressable>
              <Text variant="caption" color={theme.colors.text3} style={{ marginLeft: 6 }}>
                {timestamp}
              </Text>
            </View>
          )}
          {ctx ? (
            <Pressable
              onPress={() => onJumpToReply?.(ctx.previewText, ctx.authorLabel)}
              style={[styles.contextCard, { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft }]}
            >
              <Text variant="caption" color={theme.colors.text3}>
                {ctx.kind === 'forward' ? t('chat.forwardedFrom') : t('chat.replyingTo')}
                <Text variant="caption" style={{ color: theme.colors.text, fontWeight: '600' }}>
                  {ctx.authorLabel}
                </Text>
              </Text>
              <View style={styles.contextPreview}>
                <MarkdownText
                  text={ctx.previewText}
                  color={theme.colors.text2}
                  style={{ fontSize: 12 }}
                  serverUrl={serverUrl}
                  expressionLookup={expressionLookup}
                />
              </View>
            </Pressable>
          ) : null}
          <TranslatableMarkdownText
            messageId={message.id}
            text={bodyText}
            color={theme.colors.text}
            attachments={message.attachments}
            serverUrl={serverUrl}
            imageScope={imageScope}
            expressionLookup={expressionLookup}
            nsfwTags={message.nsfwTags}
            voiceExpiresAt={message.voiceExpiresAt}
            linkPreviews
          />
          {message.attachments?.some((attachment) => !attachment.encrypted) ? (
            <Text variant="caption" color={theme.colors.text3}>Server-readable legacy attachment</Text>
          ) : null}
          <SecureDMAttachments message={message} isVisible={isVisible} />
          {message.editedAt != null ? (
            <Text variant="caption" color={theme.colors.text3}>{t('common.edited')}</Text>
          ) : null}
          {(message.reactions?.length ?? 0) > 0 && (
            <View style={styles.reactionsRow}>
              {message.reactions!.map((reaction) => (
                <Pressable
                  key={reaction.emoji}
                  onPress={() => onToggleReaction?.(message.id, reaction.emoji)}
                  onLongPress={() => onOpenReactions?.(message, reaction.emoji)}
                  style={[
                    styles.reactionChip,
                    reaction.reacted
                      ? { backgroundColor: theme.colors.accent + '33', borderColor: theme.colors.accent }
                      : { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft },
                  ]}
                >
                  <ReactionEmoji emoji={reaction.emoji} serverUrl={serverUrl} />
                  <Text variant="caption" style={{ marginLeft: 4, color: reaction.reacted ? theme.colors.accent : theme.colors.text2 }}>
                    {reaction.count}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      </Pressable>
    </View>
  );
}, (prev, next) =>
  prev.message === next.message &&
  prev.prevMessage === next.prevMessage &&
  prev.isHighlighted === next.isHighlighted &&
  prev.expressionLookup === next.expressionLookup &&
  prev.conversation === next.conversation &&
  prev.selfUserId === next.selfUserId &&
  prev.selfUsername === next.selfUsername &&
  prev.selfAvatar === next.selfAvatar &&
  prev.serverUrl === next.serverUrl &&
  prev.imageScope === next.imageScope &&
  prev.isVisible === next.isVisible &&
  prev.onMessageLongPress === next.onMessageLongPress &&
  prev.onOpenProfile === next.onOpenProfile &&
  prev.onJumpToReply === next.onJumpToReply &&
  prev.onToggleReaction === next.onToggleReaction &&
  prev.onOpenReactions === next.onOpenReactions,
);

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function DMScreen() {
  const theme = useTheme();
  // The header steps clear of a side status area (the iPhone Duo's cover screen).
  const topBarPadding = useTopBarPadding(theme.spacing.sm);
  const { t } = useTranslation();
  const router = useRouter();
  const isFocused = useIsFocused();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const isMuted = usePushSettingsStore((s) => s.isMuted);
  const setMute = usePushSettingsStore((s) => s.setMute);
  const initiateDMCall = useCallStore((s) => s.initiateDMCall);
  const dmMuted = conversationId ? isMuted('dm', conversationId) : false;
  const { isTablet } = useDeviceLayout();

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [pendingMessages, setPendingMessages] = useState<PendingDMMessage[]>([]);
  const [activeMessage, setActiveMessage] = useState<DMMessage | null>(null);
  const [safetyReportTarget, setSafetyReportTarget] = useState<SafetyReportTarget | null>(null);
  const [hiddenSafetyArtifacts, setHiddenSafetyArtifacts] = useState<Record<string, string[]>>({});
  const [reactionsSheetState, setReactionsSheetState] = useState<{ open: boolean; reactions: ReadonlyArray<Reaction> | null; initialEmoji: string | null }>({ open: false, reactions: null, initialEmoji: null });
  const [replyToMessage, setReplyToMessage] = useState<DMMessage | null>(null);
  const [isScrollingOld, setIsScrollingOld] = useState(false);
  const [historyHeadId, setHistoryHeadId] = useState<string | null>(null);
  const [pendingJumpId, setPendingJumpId] = useState<string | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [visibleMessageIds, setVisibleMessageIds] = useState<Set<string>>(() => new Set());
  const attachmentViewabilityConfig = useRef({ itemVisiblePercentThreshold: 10, minimumViewTime: 100 }).current;
  const onAttachmentViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: Array<{ item: DMMessage | PendingDMMessage }> }) => {
    const next = new Set(viewableItems.filter(({ item }) => !isPendingDMMessage(item)).map(({ item }) => item.id));
    setVisibleMessageIds((previous) => previous.size === next.size && [...previous].every((id) => next.has(id)) ? previous : next);
  }).current;
  const [showE2EInfo, setShowE2EInfo] = useState(false);
  const [showNotificationControls, setShowNotificationControls] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [dmEncryptionState, setDmEncryptionState] = useState<DMEncryptionState | undefined>(undefined);
  const [dmStateConversationId, setDmStateConversationId] = useState<string | null>(null);
  const [dmActiveSuite, setDmActiveSuite] = useState<'v2' | 'v3' | null>(null);
  const [dmActiveKeyVersion, setDmActiveKeyVersion] = useState<number | null>(null);
  const [keyHoldersBlocked, setKeyHoldersBlocked] = useState(false);
  const [localKeyNeedsTrust, setLocalKeyNeedsTrust] = useState(false);
  const [peerKeyRecoveryPending, setPeerKeyRecoveryPending] = useState(false);
  const [keyRefreshRevision, setKeyRefreshRevision] = useState(0);
  const [missingConversationId, setMissingConversationId] = useState<string | null>(null);
  const [dmAccessBusy, setDmAccessBusy] = useState(false);
  const [dmAccessError, setDmAccessError] = useState<string | null>(null);
  const currentDmEncryptionState = dmStateConversationId === conversationId ? dmEncryptionState : undefined;
  const verifiedDmAccessRef = useRef<{ conversationId: string; state: DMEncryptionState } | null>(null);
  const flatListRef = useRef<FlatList<DMMessage | PendingDMMessage>>(null);
  const warpingToCurrentRef = useRef(false);
  const newestMessageIdRef = useRef<string | null>(null);
  const frozenMessagesRef = useRef<DMMessage[] | null>(null);
  const hiddenConversationSafetyLinksRef = useRef<Set<string> | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingActiveRef = useRef(false);
  const typingSentAtRef = useRef(0);
  const actionHandoffRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(actionHandoffRef.current), []);
  const composerBottom = useComposerKeyboardInset();


  const conversation = useDMStore((s) =>
    s.conversations.find((c) => c.id === conversationId),
  );
  const hasConversation = Boolean(conversation);
  const isOfficialSystemDM = conversation?.conversationKind === 'official_system';
  const otherPresenceStatus = usePresenceStore((s) =>
    conversation?.otherUserId ? (s.centralByUserId[conversation.otherUserId]?.status ?? null) : null,
  );
  const otherStatus = otherPresenceStatus ?? conversation?.otherStatus ?? null;
  const blocked = useBlockedUsersStore((s) => !!conversation && s.blockedUsers.has(conversation.otherUserId));
  const canSend = canSendDM(conversation, blocked);
  const messages = useDMStore((s) => s.messages[conversationId] ?? EMPTY_DM_MESSAGES);
  newestMessageIdRef.current = messages[messages.length - 1]?.id ?? null;
  const hiddenConversationSafetyLinks = useMemo(() => {
    const next = new Set(messages.flatMap((message) => [...(hiddenSafetyArtifacts[message.id] ?? []), ...safetyHiddenArtifactKeys(message.safetyArtifacts)].filter((key) => key.startsWith('link:'))));
    const previous = hiddenConversationSafetyLinksRef.current;
    if (previous?.size === next.size && [...next].every((key) => previous.has(key))) return previous;
    hiddenConversationSafetyLinksRef.current = next;
    return next;
  }, [messages, hiddenSafetyArtifacts]);
  const decryptFailure = useMemo((): 2 | 'unknown' | 'rate_limited' | null => {
    const failed = messages.filter((message) => message.systemType === 'decrypt_failed');
    if (!failed.length) return null;
    if (failed.some((message) => message.systemData?.keySyncRateLimited === true)) return 'rate_limited';
    if (failed.some((message) => message.systemData?.encryptedVersion === 2)) return 2;
    return 'unknown';
  }, [messages]);
  const failedKeyVersions = useMemo(() => messages.filter((message) => message.systemType === 'decrypt_failed')
    .map((message) => Number(message.systemData?.keyVersion))
    .filter((version) => Number.isSafeInteger(version) && version > 0), [messages]);
  const keySyncRetryAt = useMemo(() => Math.max(0, ...messages
    .filter((message) => message.systemType === 'decrypt_failed' && message.systemData?.keySyncRateLimited === true)
    .map((message) => Number(message.systemData?.retryAt) || 0)), [messages]);
  const loading = useDMStore((s) => s.loading[conversationId] ?? false);
  const latestPageStatus = useDMStore((s) => s.latestPageStatus[conversationId]);
  const hasDmKeyAccess = currentDmEncryptionState === 'synced' && !localKeyNeedsTrust;
  const currentHistoryFailed = useMemo(() => {
    if (!decryptFailure || messages.some((message) => message.messageType === 'user')) return false;
    return messages.some((message) => {
      if (message.systemType !== 'decrypt_failed') return false;
      const version = message.systemData?.keyVersion;
      if (typeof version === 'number' && dmActiveKeyVersion != null) return version >= dmActiveKeyVersion;
      return !(dmActiveSuite === 'v3' && message.systemData?.encryptedVersion === 2);
    });
  }, [decryptFailure, messages, dmActiveKeyVersion, dmActiveSuite]);
  const showHistoryLoadError = (!hasConversation && missingConversationId === conversationId)
    || (hasDmKeyAccess && latestPageStatus === 'error' && !loading);
  const checkingDmAccess = !showHistoryLoadError && (!hasConversation || currentDmEncryptionState === undefined
    || (hasDmKeyAccess && latestPageStatus !== 'ready'));
  const showDmAccessPage = !isOfficialSystemDM && (!hasConversation || !hasDmKeyAccess || latestPageStatus !== 'ready' || currentHistoryFailed);
  const hasMore = useDMStore((s) => s.hasMore[conversationId] ?? true);
  const oldestCursor = useDMStore((s) => s.oldestCursor[conversationId] ?? null);
  const fetchMessages = useDMStore((s) => s.fetchMessages);
  const releaseMessages = useDMStore((s) => s.releaseMessages);
  const fetchConversations = useDMStore((s) => s.fetchConversations);
  const markAsRead = useDMStore((s) => s.markAsRead);
  const setActiveConversationId = useDMStore((s) => s.setActiveConversationId);
  const typingUsers = useDMStore((s) => s.typingByConversation[conversationId] ?? EMPTY_TYPING_USERS);
  const sendMessage = useDMStore((s) => s.sendMessage);
  const editMessage = useDMStore((s) => s.editMessage);
  const deleteMessage = useDMStore((s) => s.deleteMessage);
  const toggleReaction = useDMStore((s) => s.toggleReaction);
  const pinnedEntries = useDMStore((s) => s.pinsByConversation[conversationId] ?? EMPTY_DM_PINS);
  const fetchPins = useDMStore((s) => s.fetchPins);
  const pinMessage = useDMStore((s) => s.pinMessage);
  const unpinMessage = useDMStore((s) => s.unpinMessage);
  const selfUser = useAuthStore((s) => s.user);
  useEffect(() => {
    if (!selfUser?.id) return;
    setPendingMessages((current) => {
      const remaining = current.filter((pending) => !hasPendingMessageArrived(pending, messages, selfUser.id));
      return remaining.length === current.length ? current : remaining;
    });
  }, [messages, selfUser?.id]);
  const accountType = useAuthStore((s) => s.user?.accountType);
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const dmMediaUrl = accountType === 'central' ? AUTH_BASE : (serverUrl ?? null);
  const dmImageScope = accountType === 'central' ? centralScope('DMs') : realmScope(serverUrl ?? '');
  const expressionLookup = useExpressionLookup(serverUrl);
  const dmSocketUrl = accountType === 'central' ? AUTH_BASE : (serverUrl ?? undefined);

  // Resolve this device's active key before exposing the conversation. A server
  // envelope alone is insufficient: the device must still be trusted and able
  // to open its local or wrapped key. Keep the previous chat's state separate.
  useEffect(() => { verifiedDmAccessRef.current = null; setDmEncryptionState(undefined); setDmStateConversationId(null); setDmActiveSuite(null); setDmActiveKeyVersion(null); setKeyHoldersBlocked(false); setLocalKeyNeedsTrust(false); setDmAccessError(null); }, [conversationId]);
  useEffect(() => {
    if (!conversationId || !hasConversation || isOfficialSystemDM) return;
    let cancelled = false;
    (async () => {
      try {
        const [manifest, deviceId] = await Promise.all([
          fetchDMKeyManifest(conversationId),
          getLocalDeviceId(),
        ]);
        if (!cancelled) {
          const localDevice = manifest.devices.find((device) => device.id === deviceId && device.userId === selfUser?.id);
          const envelopeState = deriveDMEncryptionState(manifest, deviceId);
          let encryptionState: DMEncryptionState = envelopeState;
          if (envelopeState === 'synced') {
            if (localDevice?.dmTrustState !== 'trusted' || manifest.activeKeyVersion == null) {
              encryptionState = 'locked';
            } else {
              const secret = await loadConversationSecretForCurrentDevice(
                conversationId, manifest.activeKeyVersion, false, manifest.activeSuite ?? 'v2',
              );
              if (cancelled) return;
              encryptionState = secret ? 'synced' : 'locked';
            }
          }
          verifiedDmAccessRef.current = { conversationId, state: encryptionState };
          setDmEncryptionState(encryptionState);
          setDmStateConversationId(conversationId);
          setDmActiveSuite(manifest.activeSuite ?? (manifest.activeKeyVersion == null ? null : 'v2'));
          setDmActiveKeyVersion(manifest.activeKeyVersion);
          setKeyHoldersBlocked(encryptionState === 'locked' && areAllKeyHoldersBlocked(manifest));
          setDmAccessError(null);
        }
      } catch (error) {
        if (cancelled) return;
        const canKeepVerifiedKey = verifiedDmAccessRef.current?.conversationId === conversationId
          && verifiedDmAccessRef.current.state === 'synced' && isTransientDmKeyCheckFailure(error);
        setDmEncryptionState((current) => canKeepVerifiedKey && current === 'synced' ? current : 'locked');
        setDmStateConversationId(conversationId);
        setDmAccessError(error instanceof Error ? error.message : 'Could not check this device’s DM key.');
      }
    })();
    return () => { cancelled = true; };
  }, [conversationId, keyRefreshRevision, hasConversation, isOfficialSystemDM, selfUser?.id]);

  useEffect(() => {
    const socket = getSocket(AUTH_BASE);
    if (!socket) return;
    const onKeysUpdated = (payload: { conversationId?: string }) => {
      if (payload.conversationId === conversationId) setKeyRefreshRevision((value) => value + 1);
    };
    const onTrustUpdated = () => setKeyRefreshRevision((value) => value + 1);
    socket.on('dm:keys:updated', onKeysUpdated);
    socket.on('device:trust-updated', onTrustUpdated);
    return () => {
      socket.off('dm:keys:updated', onKeysUpdated);
      socket.off('device:trust-updated', onTrustUpdated);
    };
  }, [conversationId]);

  useFocusEffect(
    useCallback(() => {
      warpingToCurrentRef.current = false;
      setHistoryHeadId(null);
      setPendingJumpId(null);
      setIsScrollingOld(false);

      return () => {
        releaseMessages(conversationId);
        if (useDMStore.getState().activeConversationId === conversationId) {
          setActiveConversationId(null);
        }
      };
    }, [conversationId, releaseMessages, setActiveConversationId]),
  );

  useEffect(() => {
    if (!isFocused || !conversationId || hasConversation) return;
    let cancelled = false;
    void fetchConversations().then(() => {
      if (!cancelled && !useDMStore.getState().conversations.some((item) => item.id === conversationId)) {
        setMissingConversationId(conversationId);
      }
    });
    return () => { cancelled = true; };
  }, [isFocused, conversationId, hasConversation, keyRefreshRevision, fetchConversations]);

  useEffect(() => {
    if (!isFocused || !conversationId) return;
    if (!showDmAccessPage) {
      setActiveConversationId(conversationId);
    } else if (useDMStore.getState().activeConversationId === conversationId) {
      setActiveConversationId(null);
    }
  }, [isFocused, conversationId, showDmAccessPage, setActiveConversationId]);

  useEffect(() => {
    if (!isFocused || !conversationId || !hasConversation) return;
    if (isOfficialSystemDM || hasDmKeyAccess) void fetchMessages(conversationId);
  }, [isFocused, conversationId, hasConversation, isOfficialSystemDM, hasDmKeyAccess, keyRefreshRevision, fetchMessages]);

  useEffect(() => {
    if (!isFocused || !conversationId || !hasConversation || showDmAccessPage) return;
    void Promise.all([
      markAsRead(conversationId),
      ...(isOfficialSystemDM ? [] : [fetchPins(conversationId)]),
    ]);
  }, [isFocused, conversationId, hasConversation, isOfficialSystemDM, showDmAccessPage, markAsRead, fetchPins]);

  // Keep the visible rows fixed while newer messages arrive. Older pages
  // and edits to visible messages can still update the list.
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
  const renderedMessages = useMemo<(DMMessage | PendingDMMessage)[]>(
    () => historyHeadId ? displayMessages : [[...pendingMessages].reverse(), displayMessages].flat(),
    [displayMessages, historyHeadId, pendingMessages],
  );

  const handleSend = async (serializedText?: string, localAttachments?: LocalComposerAttachment[], options?: ComposerSendOptions) => {
    const body = (serializedText ?? draft).trim();
    if ((!body && !localAttachments?.length) || sendingRef.current || !canSend) return;
    sendingRef.current = true;
    const pendingId = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setHistoryHeadId(null);
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
    if (conversation?.otherUserId) {
      if (dmSocketUrl) getSocket(dmSocketUrl)?.emit('dm:typing:stop', { recipientId: conversation.otherUserId });
    }
    clearTimeout(typingTimerRef.current);

    // Replies are a client convention: prepend the structured context envelope
    // (same serialization as desktop) before encrypting.
    let text = body;
    if (replyToMessage) {
      const sourcePreview = dmContextPreviewText(replyToMessage.text);
      const authorLabel = replyToMessage.senderId === conversation?.otherUserId
        ? (conversation?.otherDisplayName || conversation?.otherUsername || '')
        : (selfUser?.displayName || selfUser?.username || 'You');
      text = buildDmContextText({ v: 1, kind: 'reply', authorLabel, previewText: sourcePreview }, body);
    }

    const pendingMessage: PendingDMMessage = {
      id: pendingId,
      text: body,
      serverText: text,
      startedAt: Date.now(),
      knownMessageIds: messages.map((message) => message.id),
      attachmentNames: localAttachments?.map((attachment) => attachment.name) ?? [],
      status: 'awaiting',
      localPending: true,
    };
    setPendingMessages((current) => [...current, pendingMessage]);

    setDraft('');
    setSending(true);
    try {
      const ok = await sendMessage(
        conversationId,
        text,
        localAttachments?.length ? localAttachments : undefined,
        options,
      );
      if (ok) {
        const arrived = selfUser?.id && hasPendingMessageArrived(
          pendingMessage,
          useDMStore.getState().messages[conversationId] ?? EMPTY_DM_MESSAGES,
          selfUser.id,
        );
        if (arrived) setPendingMessages((current) => current.filter((message) => message.id !== pendingId));
        else setTimeout(() => {
          setPendingMessages((current) => current.map((message) => message.id === pendingId ? { ...message, status: 'unconfirmed' } : message));
        }, 15000);
        setReplyToMessage(null);
      } else {
        setPendingMessages((current) => current.filter((message) => message.id !== pendingId));
        setDraft((current) => current || body);
        Alert.alert(t('chat.sendFailed'), t('chat.sendFailedMsg'));
      }
    } catch (error) {
      const unconfirmed = error instanceof Error && error.message.includes('Delivery could not be confirmed');
      if (unconfirmed) {
        setPendingMessages((current) => current.map((message) => message.id === pendingId ? { ...message, status: 'unconfirmed' } : message));
      } else {
        setPendingMessages((current) => current.filter((message) => message.id !== pendingId));
        setDraft((current) => current || body);
      }
      Alert.alert(t('chat.sendFailed'), error instanceof Error ? error.message : t('chat.sendFailedMsg'));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleLoadOlder = useCallback(() => {
    if (!loading && hasMore && oldestCursor) {
      void fetchMessages(conversationId, oldestCursor);
    }
  }, [loading, hasMore, oldestCursor, conversationId, fetchMessages]);

  const handleScroll = useCallback((event: { nativeEvent: { contentOffset: { y: number } } }) => {
    const distanceFromLatest = Math.abs(event.nativeEvent.contentOffset.y);
    if (distanceFromLatest < 50) {
      warpingToCurrentRef.current = false;
      setHistoryHeadId(null);
    } else if (!warpingToCurrentRef.current && distanceFromLatest > 100) {
      setHistoryHeadId((current) => current ?? newestMessageIdRef.current);
    }
    setIsScrollingOld(distanceFromLatest > 9000);
  }, []);

  const handleWarpToCurrent = useCallback(() => {
    warpingToCurrentRef.current = true;
    setHistoryHeadId(null);
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
    setIsScrollingOld(false);
  }, []);

  const handleMessageLongPress = useCallback((msg: DMMessage) => {
    setActiveMessage((current) => current?.id === msg.id ? current : msg);
  }, []);

  const handleToggleReaction = useCallback((messageId: string, emoji: string) => {
    void toggleReaction(messageId, emoji);
  }, [toggleReaction]);

  const openProfile = useCallback((userId: string) => {
    router.push({
      pathname: '/profile/[userId]',
      params: { userId, context: 'central' },
    });
  }, [router]);

  const openOtherUserProfile = useCallback(() => {
    if (!conversation?.otherUserId) return;
    openProfile(conversation.otherUserId);
  }, [conversation?.otherUserId, openProfile]);

  const handleJumpToReply = useCallback((previewText: string, authorLabel: string) => {
    const normalizedPreview = previewText.replace(/\s+/g, ' ').trim();
    const match = messages.find((msg) => {
      if (msg.messageType === 'system') return false;
      const parsed = parseDmContextText(msg.text);
      const body = parsed ? parsed.bodyText : msg.text;
      const normalizedBody = body.replace(/\s+/g, ' ').trim();
      if (!normalizedBody.startsWith(normalizedPreview.slice(0, 60))) return false;
      const isSenderSelf = msg.senderId === selfUser?.id;
      const senderLabel = isSenderSelf
        ? (selfUser?.displayName ?? selfUser?.username ?? '')
        : (conversation?.otherDisplayName ?? conversation?.otherUsername ?? '');
      return senderLabel === authorLabel ||
        senderLabel.startsWith(authorLabel) ||
        authorLabel.startsWith(senderLabel);
    });
    if (!match) return;
    const idx = displayMessages.findIndex((m) => m.id === match.id);
    if (idx < 0) {
      warpingToCurrentRef.current = true;
      setHistoryHeadId(null);
      setPendingJumpId(match.id);
      return;
    }
    flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.4 });
    setHighlightedMessageId(match.id);
    setTimeout(() => setHighlightedMessageId(null), 2200);
  }, [messages, displayMessages, selfUser, conversation]);

  const handleJumpToMessage = useCallback((messageId: string) => {
    const idx = displayMessages.findIndex((m) => m.id === messageId);
    if (idx < 0) {
      if (messages.some((message) => message.id === messageId)) {
        warpingToCurrentRef.current = true;
        setHistoryHeadId(null);
        setPendingJumpId(messageId);
      }
      return;
    }
    flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.4 });
    setHighlightedMessageId(messageId);
    setTimeout(() => setHighlightedMessageId(null), 2200);
  }, [displayMessages, messages]);

  useEffect(() => {
    if (!pendingJumpId || historyHeadId) return;
    const index = displayMessages.findIndex((message) => message.id === pendingJumpId);
    if (index >= 0) {
      clearTimeout(actionHandoffRef.current);
      actionHandoffRef.current = setTimeout(() => {
        flatListRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.4 });
        setHighlightedMessageId(pendingJumpId);
        setTimeout(() => setHighlightedMessageId(null), 2200);
        warpingToCurrentRef.current = false;
      }, 50);
    }
    setPendingJumpId(null);
  }, [pendingJumpId, historyHeadId, displayMessages]);

  // Jumping while a sheet's Modal is still dismissing silently no-ops the
  // scroll; wait out the exit animation first.
  const jumpAfterSheetClose = useCallback((messageId: string) => {
    clearTimeout(actionHandoffRef.current);
    actionHandoffRef.current = setTimeout(() => handleJumpToMessage(messageId), 350);
  }, [handleJumpToMessage]);

  // One older page for the search sheet; resolves to whether more history remains.
  const loadOlderForSearch = useCallback(async () => {
    // fetchMessages silently no-ops while another load is in flight (e.g. the
    // list's own scroll pagination) — drain it first so our page really runs.
    while (useDMStore.getState().loading[conversationId]) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const store = useDMStore.getState();
    if (store.hasMore[conversationId] === false) return false;
    const before = store.oldestCursor[conversationId];
    if (!before) return false;
    await store.fetchMessages(conversationId, before);
    return useDMStore.getState().hasMore[conversationId] !== false;
  }, [conversationId]);

  // Stable extraData — FlatList uses this to decide when to re-call renderItem.
  // Including highlightedMessageId here ensures the highlight row gets updated
  // even when renderItem is memoized via useCallback.
  const flatListExtraData = useMemo(
    () => ({ expressionLookup, highlightedMessageId, visibleMessageIds }),
    [expressionLookup, highlightedMessageId, visibleMessageIds],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: DMMessage | PendingDMMessage; index: number }) => {
      if (isPendingDMMessage(item)) {
        return (
          <View style={styles.msgRowWrap}>
            <View style={[styles.pendingMessage, { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft }]}>
              <Text variant="caption" color={theme.colors.text3} style={{ fontWeight: '600', marginBottom: 4 }}>
                {item.status === 'awaiting' ? 'Awaiting arrival completion' : 'Arrival unconfirmed — check this conversation before retrying'}
              </Text>
              {item.text ? <Text variant="body" color={theme.colors.text3}>{item.text}</Text> : null}
              {item.attachmentNames.map((name, attachmentIndex) => (
                <Text key={`${item.id}-${attachmentIndex}`} variant="caption" color={theme.colors.text3}>📎 {name}</Text>
              ))}
            </View>
          </View>
        );
      }
      const next = renderedMessages[index + 1] ?? null;
      const prev = next && !isPendingDMMessage(next) ? next : null;
      const hidden = new Set([...hiddenConversationSafetyLinks, ...(hiddenSafetyArtifacts[item.id] ?? []), ...safetyHiddenArtifactKeys(item.safetyArtifacts)]);
      const visibleItem = hidden.size > 0 ? {
        ...item,
        text: hideReportedLinks(item.text, hidden),
        attachments: hideReportedAttachments(item.attachments, hidden),
      } : item;
      return (
        <SwipeableMessageRow
          disabled={item.messageType === 'system'}
          onReply={() => setReplyToMessage(item)}
        >
          <DMMessageRow
            message={visibleItem}
            prevMessage={prev}
            selfUserId={selfUser?.id}
            selfUsername={selfUser?.displayName ?? selfUser?.username}
            selfAvatar={selfUser?.avatar}
            conversation={conversation}
            expressionLookup={expressionLookup}
            serverUrl={dmMediaUrl}
            imageScope={dmImageScope}
            isVisible={visibleMessageIds.has(item.id)}
            isHighlighted={highlightedMessageId === item.id}
            onMessageLongPress={handleMessageLongPress}
            onOpenProfile={openProfile}
            onJumpToReply={handleJumpToReply}
            onToggleReaction={handleToggleReaction}
            onOpenReactions={(msg, emoji) => setReactionsSheetState({ open: true, reactions: msg.reactions ?? null, initialEmoji: emoji ?? null })}
          />
        </SwipeableMessageRow>
      );
    },
    // displayMessages changes when messages arrive (expected). All other deps are stable.
    [renderedMessages, hiddenSafetyArtifacts, hiddenConversationSafetyLinks, selfUser, conversation, expressionLookup, dmMediaUrl, dmImageScope, visibleMessageIds, highlightedMessageId, handleMessageLongPress, openProfile, handleJumpToReply, handleToggleReaction, theme.colors.bgElev2, theme.colors.lineSoft, theme.colors.text3],
  );

  const handleDraftChange = (value: string) => {
    setDraft(value);
    if (!conversation?.otherUserId) return;

    const socket = dmSocketUrl ? getSocket(dmSocketUrl) : null;
    if (!socket) return;

    if (value.trim().length > 0) {
      // Re-announce every 2.5s while typing continues, so a recipient who missed the first
      // start (app suspended, reconnecting) still sees it; receivers expire silent typers.
      if (!typingActiveRef.current || Date.now() - typingSentAtRef.current > 2500) {
        socket.emit('dm:typing:start', { recipientId: conversation.otherUserId });
        typingActiveRef.current = true;
        typingSentAtRef.current = Date.now();
      }
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => {
        socket.emit('dm:typing:stop', { recipientId: conversation.otherUserId });
        typingActiveRef.current = false;
      }, 2500);
      return;
    }

    if (typingActiveRef.current) socket.emit('dm:typing:stop', { recipientId: conversation.otherUserId });
    typingActiveRef.current = false;
    clearTimeout(typingTimerRef.current);
  };

  useEffect(() => {
    return () => {
      clearTimeout(typingTimerRef.current);
      if (conversation?.otherUserId) {
        if (dmSocketUrl) getSocket(dmSocketUrl)?.emit('dm:typing:stop', { recipientId: conversation.otherUserId });
      }
      typingActiveRef.current = false;
    };
  }, [conversation?.otherUserId, dmSocketUrl]);

  useEffect(() => {
    if (!showDmAccessPage) return;
    setActiveMessage(null);
    setReplyToMessage(null);
    setSafetyReportTarget(null);
    setReactionsSheetState({ open: false, reactions: null, initialEmoji: null });
    setPinsOpen(false);
    setSearchOpen(false);
  }, [showDmAccessPage]);
  const handleDmAccessRetry = async () => {
    if (dmAccessBusy || !conversationId) return;
    setDmAccessBusy(true);
    setDmAccessError(null);
    try {
      if (currentDmEncryptionState === 'pending') {
        const activated = await getConversationSecretForSend(conversationId);
        if (!activated) throw new Error('Both people need approved, updated devices before this DM can start.');
      } else {
        const secret = await retryCurrentDeviceDMKey(conversationId);
        if (!secret) throw new Error('This device has no current DM key copy. Use the recovery or device approval options below.');
      }
      setKeyRefreshRevision((value) => value + 1);
    } catch (error) {
      setDmAccessError(error instanceof Error ? error.message : 'Could not refresh this device’s DM key.');
    } finally {
      setDmAccessBusy(false);
    }
  };

  const encryptionBadge = localKeyNeedsTrust
    ? { Icon: ShieldAlert, color: '#f87171', border: 'rgba(248,113,113,0.4)', bg: 'rgba(248,113,113,0.08)', label: 'Verify device' }
    : currentDmEncryptionState === 'pending'
    ? { Icon: LockOpen, color: '#fbbf24', border: 'rgba(251,191,36,0.4)', bg: 'rgba(251,191,36,0.08)', label: 'Pending' }
    : currentDmEncryptionState === 'locked'
      ? { Icon: ShieldAlert, color: '#f87171', border: 'rgba(248,113,113,0.4)', bg: 'rgba(248,113,113,0.08)', label: 'Locked' }
      : { Icon: Lock, color: '#34d399', border: 'rgba(52,211,153,0.4)', bg: 'rgba(52,211,153,0.08)', label: dmActiveSuite === 'v3' ? 'E2EE - V3' : 'E2EE' };

  const dmSecurityPanels = isFocused && conversationId && conversation && !isOfficialSystemDM ? <>
    <DMV3UpgradeBanner
      conversationId={conversationId}
      onChanged={() => setKeyRefreshRevision((value) => value + 1)}
      onOpenAccountSecurity={() => router.push({ pathname: '/settings', params: { section: 'account-security' } })}
    />
    <DMKeyRecoveryPanel
      conversationId={conversationId}
      otherUsername={conversation.otherDisplayName ?? conversation.otherUsername}
      onIncomingChange={setPeerKeyRecoveryPending}
      onLocalKeyNeedsTrustChange={setLocalKeyNeedsTrust}
      decryptFailure={decryptFailure}
      failedKeyVersions={failedKeyVersions}
      keySyncRetryAt={keySyncRetryAt}
      onRetryMessages={async () => {
        if (decryptFailure !== 'rate_limited') {
          for (const version of failedKeyVersions) await retryCurrentDeviceDMKey(conversationId, version).catch(() => null);
          if (!failedKeyVersions.length) await retryCurrentDeviceDMKey(conversationId);
        }
        setKeyRefreshRevision((value) => value + 1);
      }}
      onOpenDeviceSettings={() => router.push({ pathname: '/settings', params: { section: 'account-security' } })}
    />
  </> : null;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.colors.bgApp }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
    <SafeAreaView style={{ flex: 1 }} edges={['top']}>
      {/* Header */}
      <View
        style={[
          styles.header,
          {
            borderBottomColor: theme.colors.lineSoft,
            ...topBarPadding,
            paddingVertical: theme.spacing.sm,
            gap: theme.spacing.sm,
          },
        ]}
      >
        <IconBtn icon={ArrowLeft} onPress={() => router.back()} accessibilityLabel={t('chat.backLabel')} />
        {conversation && (
          <Pressable
            haptic
            onPress={isOfficialSystemDM ? undefined : openOtherUserProfile}
            accessibilityRole="button"
            accessibilityLabel={t('chat.openProfile', { username: conversation.otherDisplayName ?? conversation.otherUsername })}
            style={styles.headerIdentity}
          >
            {peerKeyRecoveryPending ? <Lock size={16} color={theme.colors.danger} accessibilityLabel="DM key recovery requested" /> : null}
            <Avatar
              username={conversation.otherUsername}
              uri={conversation.otherAvatar}
              size={32}
              shape="square"
              status={otherStatus}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="subtitle" numberOfLines={1}>
                {conversation.otherDisplayName ?? conversation.otherUsername}
              </Text>
              <Text variant="caption" color={theme.colors.text3} numberOfLines={1}>
                {isOfficialSystemDM ? 'Verified · read-only announcements' : t(`status.${otherStatus && otherStatus !== 'invisible' ? otherStatus : 'invisible'}`)}
              </Text>
            </View>
          </Pressable>
        )}
        {!conversation && (
          <Text variant="subtitle" style={{ flex: 1 }} numberOfLines={1}>
            {conversationId}
          </Text>
        )}
        {!isOfficialSystemDM && !checkingDmAccess && <TouchableOpacity
          onPress={() => setShowE2EInfo(true)}
          accessibilityLabel={t('chat.e2eeInfo')}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: encryptionBadge.border, backgroundColor: encryptionBadge.bg }}
        >
          <encryptionBadge.Icon size={16} color={encryptionBadge.color} />
          <Text variant="caption" style={{ color: encryptionBadge.color, fontWeight: '600' }}>{encryptionBadge.label}</Text>
        </TouchableOpacity>}
        {/* Video call button intentionally absent (parity with desktop): camera is
            volunteered from inside a call, never forced by the call action. */}
        {conversationId && !isOfficialSystemDM && !showDmAccessPage && (
          <IconBtn icon={Phone} onPress={() => initiateDMCall(conversationId, 'audio')} accessibilityLabel={t('chat.startAudioCall')} />
        )}
        {conversationId && isTablet && !isOfficialSystemDM && !showDmAccessPage ? (
          <>
            <IconBtn icon={Search} onPress={() => setSearchOpen(true)} accessibilityLabel={t('chat.searchTitle')} />
            <IconBtn icon={Pin} onPress={() => setPinsOpen(true)} accessibilityLabel={t('server.pinnedAccessibility')} />
            <IconBtn icon={dmMuted ? BellOff : Bell} onPress={() => setShowNotificationControls(true)} accessibilityLabel={t('chat.dmNotifSettings')} />
          </>
        ) : conversationId && !isOfficialSystemDM && !showDmAccessPage ? (
          <IconBtn
            icon={EllipsisVertical}
            onPress={() => setActionsOpen(true)}
            accessibilityLabel={t('chat.conversationActions')}
          />
        ) : null}
      </View>

      {showDmAccessPage && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.dmAccessPage} keyboardShouldPersistTaps="handled">
          {checkingDmAccess ? (
            <View style={styles.dmAccessContent}>
              <Lock size={36} color={theme.colors.accent} />
              <Text variant="title" accessibilityRole="header" style={styles.centerText}>
                {t('chat.openingEncryptedDm')}
              </Text>
              <ActivityIndicator color={theme.colors.accent} accessible={false} />
            </View>
          ) : showHistoryLoadError ? (
            <View style={styles.dmAccessContent}>
              <Text variant="title" accessibilityRole="header" style={styles.centerText}>
                {t('chat.dmHistoryLoadError')}
              </Text>
              <Pressable accessibilityRole="button" onPress={() => {
                if (hasConversation) void fetchMessages(conversationId);
                else {
                  setMissingConversationId(null);
                  setKeyRefreshRevision((value) => value + 1);
                }
              }}
                style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: theme.colors.accent }}>
                <Text variant="bodySmall" color={theme.colors.textOnAccent}>{t('chat.retryDmHistory')}</Text>
              </Pressable>
            </View>
          ) : <>
            <View style={styles.dmAccessContent}>
              <ShieldAlert size={36} color={currentDmEncryptionState === 'pending' ? '#fbbf24' : theme.colors.danger} />
              <Text variant="title" accessibilityRole="header" style={styles.centerText}>
                {hasDmKeyAccess ? 'DM key recovery' :
                  currentDmEncryptionState === 'pending' ? 'Start this encrypted DM' :
                    localKeyNeedsTrust ? 'Trust this device to read this DM' :
                      dmActiveSuite === 'v3' ? 'V3 key needed on this device' : 'DM key needed on this device'}
              </Text>
              {!hasDmKeyAccess && <Text variant="bodySmall" color={theme.colors.text2} style={styles.centerText}>
                {currentDmEncryptionState === 'pending'
                  ? 'Both people need approved, updated devices before this conversation can create its first key. Starting will use V3 when this build supports it.'
                  : 'Approve this device in Account Security or use the key recovery options below. Recovering messages requires an existing copy of the key.'}
              </Text>}
              {keyHoldersBlocked ? <Text variant="caption" style={[styles.centerText, { color: '#fbbf24' }]}>{t('chat.retrustBanner')}</Text> : null}
              {dmAccessError ? <Text variant="caption" color={theme.colors.danger} style={styles.centerText}>{dmAccessError}</Text> : null}
              {!hasDmKeyAccess && <View style={styles.dmAccessActions}>
                <Pressable accessibilityRole="button" disabled={dmAccessBusy} onPress={() => void handleDmAccessRetry()}
                  style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: dmAccessBusy ? theme.colors.bgElev3 : theme.colors.accent }}>
                  <Text variant="bodySmall" color={dmAccessBusy ? theme.colors.text3 : theme.colors.textOnAccent}>
                    {dmAccessBusy ? 'Checking…' : currentDmEncryptionState === 'pending' ? 'Start encrypted DM' : 'Retry key sync'}
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/settings', params: { section: 'account-security' } })}
                  style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, backgroundColor: theme.colors.bgElev3 }}>
                  <Text variant="bodySmall">Account Security</Text>
                </Pressable>
              </View>}
            </View>
            {dmSecurityPanels}
          </>}
        </ScrollView>
      )}

      {/* Conversation actions sheet (search / pins / notifications) */}
      <Sheet open={actionsOpen && !showDmAccessPage} onClose={() => setActionsOpen(false)} maxHeightFraction={0.4}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 4 }}>
          {([
            { key: 'search', Icon: Search, label: t('chat.searchTitle'), onPress: () => setSearchOpen(true) },
            { key: 'pins', Icon: Pin, label: t('chat.pinnedMessages'), onPress: () => setPinsOpen(true) },
            { key: 'notifications', Icon: dmMuted ? BellOff : Bell, label: t('chat.dmNotifications'), onPress: () => setShowNotificationControls(true) },
          ] as const).map(({ key, Icon, label, onPress }) => (
            <Pressable
              key={key}
              haptic
              onPress={() => {
                setActionsOpen(false);
                // iOS won't present a Modal while another is dismissing; wait out the exit animation.
                clearTimeout(actionHandoffRef.current);
                actionHandoffRef.current = setTimeout(onPress, 300);
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingVertical: 14,
                paddingHorizontal: 12,
                borderRadius: theme.radius.md,
                backgroundColor: theme.colors.bgElev2,
              }}
            >
              <Icon size={18} color={theme.colors.text2} />
              <Text variant="body" color={theme.colors.text}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>

      {/* DM notification controls modal */}
      <Modal
        visible={showNotificationControls}
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
        transparent
        animationType="fade"
        onRequestClose={() => setShowNotificationControls(false)}
        statusBarTranslucent
      >
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', alignItems: 'center', padding: 24 }}
          activeOpacity={1}
          onPress={() => setShowNotificationControls(false)}
        >
          <TouchableOpacity activeOpacity={1} onPress={() => {}} style={{ width: '100%', maxWidth: 420 }}>
            <View style={{ backgroundColor: theme.colors.bgElev1, borderRadius: theme.radius.xl, overflow: 'hidden' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20, borderBottomWidth: 1, borderBottomColor: theme.colors.lineSoft }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: theme.colors.bgElev2, alignItems: 'center', justifyContent: 'center' }}>
                  {dmMuted ? <BellOff size={22} color={theme.colors.text2} /> : <Bell size={22} color={theme.colors.accent} />}
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="subtitle" style={{ fontWeight: '700' }}>{t('chat.dmNotifications')}</Text>
                  <Text variant="caption" color={theme.colors.text3}>
                    {dmMuted ? t('chat.dmMutedForConversation') : t('chat.dmEnabledForConversation')}
                  </Text>
                </View>
              </View>

              <View style={{ padding: 20, gap: 12 }}>
                <Text variant="bodySmall" color={theme.colors.text2}>
                  {dmMuted ? t('chat.dmMutedStatusDesc') : t('chat.dmEnabledStatusDesc')}
                </Text>

                {([
                  { muted: false as boolean, label: t('chat.dmUnmuted'), description: t('chat.dmUnmutedOptionDesc') },
                  { muted: true as boolean, label: t('chat.dmMutedOption'), description: t('chat.dmMutedOptionDesc') },
                ]).map((option) => {
                  const selected = dmMuted === option.muted;
                  return (
                    <Pressable
                      key={option.label}
                      haptic
                      onPress={() => {
                        if (!conversationId || selected) return;
                        void setMute('dm', conversationId, option.muted);
                      }}
                      style={{
                        minHeight: 58,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        backgroundColor: selected ? theme.colors.accent + '18' : theme.colors.bgElev2,
                        borderRadius: theme.radius.md,
                        borderWidth: 1,
                        borderColor: selected ? theme.colors.accentRim : theme.colors.lineSoft,
                        paddingHorizontal: 16,
                        paddingVertical: 10,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text variant="subtitle" color={theme.colors.text}>{option.label}</Text>
                        <Text variant="caption" color={theme.colors.text3}>{option.description}</Text>
                      </View>
                      <View
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 11,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: selected ? theme.colors.accent : theme.colors.bgElev1,
                          borderWidth: selected ? 0 : 1,
                          borderColor: theme.colors.lineSoft,
                        }}
                      >
                        {selected ? <Check size={14} color={theme.colors.textOnAccent} /> : null}
                      </View>
                    </Pressable>
                  );
                })}

                <Pressable
                  haptic
                  onPress={() => setShowNotificationControls(false)}
                  style={{
                    backgroundColor: theme.colors.bgElev2,
                    borderRadius: theme.radius.md,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                  }}
                >
                  <Text variant="subtitle" color={theme.colors.text2}>{t('chat.done')}</Text>
                </Pressable>
              </View>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* E2EE info modal */}
      <Modal visible={showE2EInfo} transparent animationType="fade" onRequestClose={() => setShowE2EInfo(false)} statusBarTranslucent
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}>
        <TouchableOpacity style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', alignItems: 'center', padding: 24 }} activeOpacity={1} onPress={() => setShowE2EInfo(false)}>
          <TouchableOpacity activeOpacity={1} onPress={() => {}} style={{ width: '100%', maxWidth: 420 }}>
            <View style={{ backgroundColor: theme.colors.bgElev1, borderRadius: theme.radius.xl, overflow: 'hidden' }}>
              {/* Header */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20, borderBottomWidth: 1, borderBottomColor: theme.colors.lineSoft }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(52,211,153,0.15)', alignItems: 'center', justifyContent: 'center' }}>
                  <Lock size={22} color="#34d399" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="subtitle" style={{ fontWeight: '700' }}>{t('chat.messageEncryption')}</Text>
                  <Text variant="caption" color={theme.colors.text3}>{t('chat.messagesProtected')}</Text>
                </View>
              </View>

              {/* Body */}
              <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ padding: 20, gap: 16 }}>
                <View style={{ gap: 4 }}>
                  <Text variant="body" style={{ fontWeight: '600' }}>{dmActiveSuite === 'v3' ? 'V3 encrypted messages' : t('chat.dmV2TextHeading')}</Text>
                  <Text variant="caption" color={theme.colors.text2} style={{ lineHeight: 18 }}>
                    {dmActiveSuite === 'v3' ? 'New messages use a fresh conversation key. Earlier V2 messages remain readable with their original key.' : t('chat.dmV2TextDesc')}
                  </Text>
                </View>

                <View style={{ gap: 4 }}>
                  <Text variant="body" style={{ fontWeight: '600' }}>{t('chat.deviceKeyExchange')}</Text>
                  <Text variant="caption" color={theme.colors.text2} style={{ lineHeight: 18 }}>
                    {dmActiveSuite === 'v3' ? 'Trusted devices receive the new key through a hybrid X25519 + ML-KEM-1024 envelope.' : t('chat.dmV2KeyDesc')}
                  </Text>
                </View>

                <View style={{ gap: 4 }}>
                  <Text variant="body" style={{ fontWeight: '600' }}>{t('chat.messageStorage')}</Text>
                  <Text variant="caption" color={theme.colors.text2} style={{ lineHeight: 18 }}>
                    {t('chat.dmV2StorageDesc')}
                  </Text>
                </View>

                <View style={{ backgroundColor: 'rgba(52,211,153,0.1)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(52,211,153,0.25)', padding: 12 }}>
                  <Text variant="caption" style={{ color: '#6ee7b7', lineHeight: 17 }}>
                    <Text variant="caption" style={{ fontWeight: '700', color: '#6ee7b7' }}>{t('chat.securityNote')}</Text>
                    {dmActiveSuite === 'v3' ? ' V3 protects new key establishment. Older V2 history and notification previews have separate protection.' : t('chat.dmV2SecurityNote')}
                  </Text>
                </View>
              </ScrollView>

              {/* Footer */}
              <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.lineSoft }}>
                <TouchableOpacity onPress={() => setShowE2EInfo(false)} style={{ backgroundColor: theme.colors.accent, borderRadius: theme.radius.md, paddingVertical: 10, alignItems: 'center' }}>
                  <Text variant="body" style={{ color: '#fff', fontWeight: '600' }}>{t('chat.gotIt')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {!showDmAccessPage ? <Animated.View style={{ flex: 1 }} entering={isOfficialSystemDM ? undefined : dmChatEntrance}>
        {dmSecurityPanels}
        <SwipeSidebarContainer style={{ overflow: 'hidden' }}>
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }}>
          <FlatList
            ref={flatListRef}
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            keyboardShouldPersistTaps="handled"
            onScrollBeginDrag={dismissKeyboard}
            // Tapping the conversation closes the keyboard, as in other chat apps.
            onTouchStart={dismissKeyboard}
            onScroll={handleScroll}
            scrollEventThrottle={100}
            inverted
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 50 }}
            data={renderedMessages}
            keyExtractor={(item) => item.id}
            extraData={flatListExtraData}
            renderItem={renderItem}
            viewabilityConfig={attachmentViewabilityConfig}
            onViewableItemsChanged={onAttachmentViewableItemsChanged}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingVertical: 8 }}
            onEndReached={handleLoadOlder}
            onEndReachedThreshold={0.3}
            maxToRenderPerBatch={8}
            updateCellsBatchingPeriod={50}
            windowSize={5}
            initialNumToRender={20}
            removeClippedSubviews={Platform.OS === 'android'}
            onScrollToIndexFailed={({ averageItemLength, index }) => {
              flatListRef.current?.scrollToOffset({
                offset: index * averageItemLength,
                animated: true,
              });
            }}
            ListFooterComponent={
              loading ? (
                <View style={{ padding: 12 }}>
                  <ActivityIndicator color={theme.colors.accent} />
                </View>
              ) : null
            }
          />
            <View pointerEvents="box-none" style={styles.messageListOverlays}>
              <AnimatedTypingBar visible={typingUsers.length > 0} style={[styles.typingBar, { backgroundColor: theme.colors.bgElev1, borderTopColor: theme.colors.lineSoft }]}>
                <Avatar
                  username={conversation?.otherUsername ?? t('notifications.someone')}
                  uri={conversation?.otherAvatar ?? null}
                  size={20}
                  shape="square"
                  showStatus={false}
                />
                <Text variant="caption" color={theme.colors.text3} numberOfLines={1}>
                  {t('chat.isTyping', { name: conversation?.otherDisplayName ?? conversation?.otherUsername ?? t('notifications.someone') })}
                </Text>
              </AnimatedTypingBar>
            {showOldMessagesBanner && (
            <View style={[styles.oldMessagesBanner, { backgroundColor: theme.colors.bgElev1, borderTopColor: theme.colors.lineSoft }]}>
              <Text variant="caption" color={theme.colors.text3} style={{ flex: 1 }}>
                {t('chat.viewingOldMessages')}
              </Text>
              <TouchableOpacity onPress={handleWarpToCurrent} style={[styles.warpBtn, { backgroundColor: theme.colors.accent }]}>
                <Text variant="caption" style={{ color: '#fff', fontWeight: '600' }}>
                  {t('chat.warpToCurrent')}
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
                <Text variant="caption" color={theme.colors.accent}>
                  {replyToMessage.senderId === conversation?.otherUserId
                    ? (conversation?.otherDisplayName ?? conversation?.otherUsername ?? '')
                    : (selfUser?.displayName ?? selfUser?.username ?? '')}
                </Text>
                {'  '}{(parseDmContextText(replyToMessage.text)?.bodyText ?? replyToMessage.text) || t('chat.attachment')}
              </Text>
              <TouchableOpacity onPress={() => setReplyToMessage(null)} style={{ padding: 4 }}>
                <X color={theme.colors.text3} size={14} />
              </TouchableOpacity>
            </View>
          )}
          {!isOfficialSystemDM && <DMRequestBanner conversation={conversation} />}
          {isOfficialSystemDM ? (
            <View style={{ padding: 14, borderTopWidth: 1, borderTopColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev1 }}>
              <Text variant="bodySmall" color={theme.colors.text3} style={{ textAlign: 'center' }}>Official CatRealm announcements are read-only.</Text>
            </View>
          ) : <MobileComposer
            value={draft}
            onChangeText={handleDraftChange}
            placeholder={t('chat.messagePlaceholder', { name: conversation?.otherDisplayName ?? conversation?.otherUsername ?? '' })}
            onSend={(serializedText, _attachments, localAttachments, options) => {
              if (sendingRef.current) return false;
              void handleSend(serializedText, localAttachments, options);
              return undefined;
            }}
            disabled={sending || !canSend}
            bottomInset={composerBottom}
            expressionLookup={expressionLookup}
            serverUrl={dmMediaUrl}
            deferUpload
            voiceMessages
          />}
        </View>
        </SwipeSidebarContainer>
      </Animated.View> : null}

      {!showDmAccessPage ? <MessageActionSheet
        open={Boolean(activeMessage)}
        onClose={() => setActiveMessage(null)}
        expressionLookup={expressionLookup}
        serverUrl={serverUrl}
        isDm
        initialEditText={activeMessage?.text ?? ''}
        translationMessageId={activeMessage?.id}
        translationText={activeMessage ? (parseDmContextText(activeMessage.text)?.bodyText ?? activeMessage.text) : null}
        reactions={activeMessage?.reactions}
        onViewReactions={() => {
          if (!activeMessage) return;
          const current = activeMessage;
          setActiveMessage(null);
          setReactionsSheetState({ open: true, reactions: current.reactions ?? null, initialEmoji: null });
        }}
        canEdit={Boolean(activeMessage && activeMessage.senderId === selfUser?.id)}
        canDelete={Boolean(activeMessage && activeMessage.senderId === selfUser?.id)}
        onReply={() => {
          if (!activeMessage) return;
          setReplyToMessage(activeMessage);
          setActiveMessage(null);
        }}
        onReact={(token) => {
          if (!activeMessage) return;
          void toggleReaction(activeMessage.id, token);
        }}
        isPinned={Boolean(activeMessage && pinnedEntries.some((entry) => entry.messageId === activeMessage.id))}
        onPin={activeMessage?.messageType === 'system' ? undefined : () => {
          if (!activeMessage) return;
          const isPinned = pinnedEntries.some((entry) => entry.messageId === activeMessage.id);
          if (isPinned) {
            void unpinMessage(activeMessage.id);
          } else {
            void pinMessage(activeMessage.id);
          }
          setActiveMessage(null);
        }}
        onEdit={(nextText) => {
          if (!activeMessage) return;
          return editMessage(activeMessage.id, nextText);
        }}
        onCopy={() => {
          if (!activeMessage) return;
          void Share.share({ message: activeMessage.text });
          setActiveMessage(null);
        }}
        onDelete={() => {
          if (!activeMessage) return;
          void deleteMessage(activeMessage.id);
        }}
        onReport={activeMessage
          && activeMessage.senderId !== selfUser?.id
          && reportableSafetyArtifacts(activeMessage.text, activeMessage.attachments).length > 0
          ? () => {
            if (!activeMessage || !conversationId) return;
            setSafetyReportTarget({
              scopeKind: 'dm',
              scopeId: conversationId,
              messageId: activeMessage.id,
              senderLabel: conversation?.otherDisplayName ?? conversation?.otherUsername ?? 'this user',
              messageText: activeMessage.text,
              attachments: activeMessage.attachments,
            });
          }
          : undefined}
      /> : null}

      {!showDmAccessPage ? <SafetyReportSheet
        target={safetyReportTarget}
        onClose={() => setSafetyReportTarget(null)}
        onSubmitted={(messageId, artifactKey) => setHiddenSafetyArtifacts((current) => ({
          ...current,
          [messageId]: [...new Set([...(current[messageId] ?? []), artifactKey])],
        }))}
      /> : null}

      {!showDmAccessPage ? <MessageReactionsSheet
        open={reactionsSheetState.open}
        onClose={() => setReactionsSheetState({ open: false, reactions: null, initialEmoji: null })}
        reactions={reactionsSheetState.reactions}
        serverUrl={serverUrl}
        initialEmoji={reactionsSheetState.initialEmoji}
      /> : null}

      {/* Search sheet */}
      {!showDmAccessPage ? <DMSearchSheet
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        messages={messages}
        selfUserId={selfUser?.id}
        selfName={selfUser?.displayName ?? selfUser?.username}
        selfAvatar={selfUser?.avatar}
        otherName={conversation?.otherDisplayName ?? conversation?.otherUsername}
        otherAvatar={conversation?.otherAvatar}
        serverUrl={serverUrl}
        expressionLookup={expressionLookup}
        hasOlder={hasMore}
        onLoadOlder={loadOlderForSearch}
        onSelectResult={jumpAfterSheetClose}
      /> : null}

      {/* Pinned messages sheet */}
      {!showDmAccessPage ? <Sheet open={pinsOpen} onClose={() => setPinsOpen(false)} maxHeightFraction={0.7}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Text variant="subtitle">{t('chat.pinnedMessages')}</Text>
        </View>
        {pinnedEntries.length === 0 ? (
          <View style={{ padding: 16 }}>
            <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.noPinnedMessages')}</Text>
          </View>
        ) : (
          <FlatList
            data={pinnedEntries}
            keyExtractor={(entry) => entry.messageId}
            contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 16 }}
            renderItem={({ item }) => {
              const isOther = item.message.senderId === conversation?.otherUserId;
              const senderName = isOther
                ? (conversation?.otherDisplayName ?? conversation?.otherUsername ?? '')
                : (selfUser?.displayName ?? selfUser?.username ?? '');
              const avatarUri = isOther ? (conversation?.otherAvatar ?? null) : (selfUser?.avatar ?? null);
              const body = parseDmContextText(item.message.text)?.bodyText ?? item.message.text;
              return (
                <Pressable
                  haptic
                  onPress={() => {
                    setPinsOpen(false);
                    jumpAfterSheetClose(item.messageId);
                  }}
                  style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.lineSoft }}
                >
                  <Avatar username={senderName} uri={avatarUri} size={32} shape="square" showStatus={false} />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                      <Text variant="subtitle" numberOfLines={1}>{senderName}</Text>
                      <Text variant="caption" color={theme.colors.text3}>{formatMessageTimestamp(item.message.createdAt)}</Text>
                    </View>
                    {body ? (
                      <MarkdownText
                        text={body}
                        color={theme.colors.text2}
                        style={{ fontSize: 13 }}
                        serverUrl={serverUrl}
                        expressionLookup={expressionLookup}
                      />
                    ) : (
                      <Text variant="bodySmall" color={theme.colors.text3}>{t('chat.attachment')}</Text>
                    )}
                  </View>
                </Pressable>
              );
            }}
          />
        )}
      </Sheet> : null}
    </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  dmAccessPage: {
    flexGrow: 1,
    justifyContent: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: 520,
    padding: 24,
    gap: 16,
  },
  dmAccessContent: {
    alignItems: 'center',
    gap: 12,
  },
  centerText: {
    textAlign: 'center',
  },
  dmAccessActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
  },
  headerIdentity: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  systemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 6,
    gap: 8,
    opacity: 0.7,
  },
  msgRowWrap: {
    position: 'relative',
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  msgRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 12,
    paddingBottom: 2,
    gap: 10,
  },
  messageIdentityButton: {
    minHeight: 36,
    minWidth: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messageNameButton: {
    minHeight: 24,
    minWidth: 0,
    alignItems: 'flex-start',
    justifyContent: 'center',
    maxWidth: '72%',
  },
  avatarPlaceholder: {
    width: 36,
  },
  msgMeta: {
    flexDirection: 'row',
    alignItems: 'baseline',
    marginBottom: 2,
  },
  contextCard: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 4,
  },
  contextPreview: {
    marginTop: 3,
    maxHeight: 60,
    overflow: 'hidden',
    opacity: 0.85,
  },
  reactionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 4,
  },
  reactionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  typingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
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
  warpBtn: {
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
