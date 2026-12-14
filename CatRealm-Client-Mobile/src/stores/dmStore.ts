/**
 * DM store — direct-message conversations (1:1).
 * Real implementation: CatRealm-Client/src/stores/dmStore.ts.
 *
 * Mobile note: messages are E2EE on the wire. The web client decrypts before
 * pushing to this store; the mobile client must do the same. Crypto utilities
 * will live in `src/lib/crypto.ts` (port of relevant pieces from web client).
 */

import { create } from 'zustand';
import type { DMConversation, DMMessage, DMReaction, MessageAttachment } from '@/types';
import { createAuthenticatedApi } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { encryptDMV2, getDMPayloadVersion } from '@/utils/dmCrypto';
import { fetchDMKeyManifest, getLocalConversationSecret, loadConversationSecretForCurrentDevice, scheduleTrustedDeviceKeySync } from '@/lib/dmKeyStore';
import { encryptNotificationPreviewForDevice } from '@/lib/notificationPreviewCrypto';
import { dmContextPreviewText } from '@/lib/dmContext';
import { getConversationSecretForSend } from '@/lib/dmKeyStore';
import { createDMKeyBatchLoader, decodeDMPayload } from '@/lib/decodeDMPayload';
import { debugLog } from '@/lib/debugLog';
import { appendFormDataFile } from '@/lib/formData';
import { encryptDmAttachment } from '@/lib/dmAttachmentCrypto';
import type { File as ExpoFile } from 'expo-file-system';
import { buildSafetyMessageMetadata } from '@/lib/safetyMetadata';
import { captureAccountSession } from '@/lib/accountSession';
import { getLocalDeviceId } from '@/lib/deviceIdentity';
import { canSendDM } from '@/lib/dmRequests';
import { mergeDMMessagePage } from '@/lib/dmMessageCache';
import { useBlockedUsersStore } from './blockedUsersStore';

function dmWriteError(error: unknown, fallback: string): Error {
  const response = (error as { response?: { status?: number; data?: { error?: unknown; message?: unknown } } })?.response;
  const serverMessage = response?.data?.error ?? response?.data?.message;
  if (typeof serverMessage === 'string' && serverMessage.trim()) return new Error(serverMessage.trim().slice(0, 300));
  if (typeof response?.status === 'number') return new Error(`The server could not complete this DM (HTTP ${response.status}). Please retry.`);
  return error instanceof Error && error.message ? error : new Error(fallback);
}

/** File picked on-device, sent as multipart alongside the encrypted payload. */
export type DmLocalAttachment = {
  uri: string;
  name: string;
  mime: string;
  isNsfw?: boolean;
};

function formatNotificationSenderName(user?: { username?: string | null; displayName?: string | null } | null) {
  const username = (user?.username ?? '').trim();
  const displayName = (user?.displayName ?? '').trim();
  if (displayName && username && displayName.toLowerCase() !== username.toLowerCase()) {
    return `${displayName} - @${username}`;
  }
  return username ? `@${username}` : 'New message';
}

interface ServerDMMessage {
  id: string;
  conversationId?: string;
  conversation_id?: string;
  senderId?: string;
  sender_id: string;
  recipientId?: string;
  recipient_id: string;
  encryptedPayload?: string | null;
  encrypted_payload?: string | null;
  text?: string | null;
  messageType?: 'user' | 'system';
  message_type?: 'user' | 'system';
  systemType?: string | null;
  system_type?: string | null;
  systemData?: Record<string, unknown> | null;
  system_data?: Record<string, unknown> | null;
  systemText?: string | null;
  system_text?: string | null;
  content?: string | null;
  attachment_url?: string | null;
  attachment_type?: string | null;
  attachment_size?: number | null;
  attachment_name?: string | null;
  attachments?: DMMessage['attachments'];
  nsfw_tags?: string[];
  nsfwTags?: string[];
  reactions?: DMMessage['reactions'];
  createdAt?: number;
  created_at: number;
  delivered?: boolean | number;
  voice_expires_at?: number | null;
  scheduled_at?: number | null;
  edited_at?: number | null;
  editedAt?: number | null;
  safety_artifacts?: DMMessage['safetyArtifacts'];
}

function normalizeDmReactions(reactions: unknown, userId: string | undefined): DMReaction[] {
  if (!Array.isArray(reactions)) return [];
  return reactions
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const item = entry as { emoji?: unknown; users?: unknown; count?: unknown; reacted?: unknown };
      const emoji = typeof item.emoji === 'string' ? item.emoji : '';
      if (!emoji) return null;
      const users = Array.isArray(item.users)
        ? item.users.filter((u: unknown): u is string => typeof u === 'string')
        : [];
      const count = typeof item.count === 'number' ? item.count : users.length;
      const reacted = typeof item.reacted === 'boolean'
        ? item.reacted
        : Boolean(userId && users.includes(userId));
      return { emoji, users, count, reacted };
    })
    .filter((entry): entry is DMReaction => Boolean(entry));
}

function normalizeDmMessageType(message: ServerDMMessage): 'user' | 'system' {
  return (message.message_type ?? message.messageType) === 'system' ? 'system' : 'user';
}

function normalizeSystemText(message: ServerDMMessage, currentUserId?: string): string {
  const systemType = message.system_type ?? message.systemType;
  if (systemType === 'dm_e2ee_upgraded') {
    return 'This DM began using V2 end-to-end encryption.';
  }
  if (systemType === 'dm_e2ee_v3_upgraded') {
    return 'This DM began using V3 hybrid end-to-end encryption.';
  }
  if (systemType === 'dm_v1_history_deleted') {
    const count = normalizeSystemData(message)?.deletedCount;
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
      return `${count} older V1 ${count === 1 ? 'message was' : 'messages were'} deleted during the V2 encryption migration.`;
    }
  }
  const text = message.system_text ?? message.systemText ?? message.content ?? message.text;
  if (typeof text === 'string' && text.trim()) return text;
  const data = normalizeSystemData(message);
  const actor = typeof data?.actorDisplayName === 'string' && data.actorDisplayName
    ? data.actorDisplayName
    : typeof data?.actorUsername === 'string' && data.actorUsername
      ? data.actorUsername
      : 'Someone';
  switch (systemType) {
    case 'call_declined': return `${actor} declined the call`;
    case 'call_cancelled': return data?.actorUserId === currentUserId ? 'Call cancelled' : 'Missed call';
    case 'call_ended': {
      const duration = typeof data?.duration === 'number' ? data.duration : null;
      return duration === null ? 'Call ended' : `Call ended • ${formatCallDuration(duration)}`;
    }
    case 'central_limit_warning':
      return (typeof data?.warningText === 'string' && data.warningText)
        ? data.warningText
        : "Modified Clients are welcomed but not to overwhelm central's resources! If you continue this or attempt to override Central's Limitations your account will be limited.";
    case 'central_account_limited': {
      const limitedUntil = typeof data?.limitedUntil === 'number' ? data.limitedUntil : null;
      const untilLabel = limitedUntil
        ? new Date(limitedUntil * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        : null;
      return untilLabel
        ? `This account has been limited by Central: DM and group-chat calls are disabled until ${untilLabel}.`
        : 'This account has been limited by Central: DM and group-chat calls are disabled for 14 days.';
    }
    default: return '';
  }
}

function formatCallDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.max(0, Math.floor(totalSeconds % 60));
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function normalizeSystemData(message: ServerDMMessage): Record<string, unknown> | null {
  const value = message.system_data ?? message.systemData;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function normalizeAttachments(message: ServerDMMessage): MessageAttachment[] | null {
  const attachments = message.attachments;
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  return attachments;
}

function normalizeNsfwTags(message: ServerDMMessage): string[] {
  const tags = message.nsfw_tags ?? message.nsfwTags;
  if (!Array.isArray(tags)) return [];
  return tags
    .filter((tag): tag is string => typeof tag === 'string')
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
}

function normalizeCreatedAt(message: ServerDMMessage): number {
  const value = message.created_at ?? message.createdAt ?? Date.now();
  return value < 10_000_000_000 ? value * 1000 : value;
}

async function decodeMessageText(
  message: ServerDMMessage,
  conversationId: string,
  currentUserId?: string,
  loadSecret?: (conversationId: string, keyVersion: number) => Promise<string | null>,
): Promise<string> {
  if (normalizeDmMessageType(message) === 'system') return normalizeSystemText(message, currentUserId);
  const encryptedPayload = message.encrypted_payload ?? message.encryptedPayload;
  if (typeof encryptedPayload !== 'string' || !encryptedPayload) throw new Error('Missing encrypted DM payload');
  return decodeDMPayload(encryptedPayload, conversationId, loadSecret);
}

async function mapServerMessage(
  message: ServerDMMessage,
  conversationId: string,
  currentUserId: string | undefined,
  loadSecret?: (conversationId: string, keyVersion: number) => Promise<string | null>,
): Promise<DMMessage> {
  const serverConversationId = message.conversation_id ?? message.conversationId ?? conversationId;
  return {
    id: message.id,
    conversationId: serverConversationId,
    senderId: message.sender_id ?? message.senderId ?? '',
    recipientId: message.recipient_id ?? message.recipientId ?? '',
    text: await decodeMessageText(message, serverConversationId, currentUserId, loadSecret),
    messageType: normalizeDmMessageType(message),
    systemType: message.system_type ?? message.systemType ?? null,
    systemData: normalizeSystemData(message),
    attachmentUrl: message.attachment_url ?? null,
    attachmentType: message.attachment_type ?? null,
    attachmentSize: message.attachment_size ?? null,
    attachmentName: message.attachment_name ?? null,
    attachments: normalizeAttachments(message),
    nsfwTags: normalizeNsfwTags(message),
    reactions: normalizeDmReactions(message.reactions, currentUserId),
    createdAt: normalizeCreatedAt(message),
    delivered: Boolean(message.delivered),
    read: false,
    voiceExpiresAt: message.voice_expires_at ?? null,
    scheduledAt: message.scheduled_at ?? null,
    editedAt: (message.edited_at ?? message.editedAt) ? Number(message.edited_at ?? message.editedAt) * 1000 : null,
    safetyArtifacts: message.safety_artifacts ?? [],
  };
}

function mapDMDecryptFailure(message: ServerDMMessage, conversationId: string, cause: unknown): DMMessage {
  const response = (cause as { response?: { status?: number; headers?: Record<string, string> } })?.response;
  const rateLimited = response?.status === 429;
  const encryptedPayload = message.encrypted_payload ?? message.encryptedPayload;
  const encryptedVersion = typeof encryptedPayload === 'string' ? getDMPayloadVersion(encryptedPayload) : null;
  let failedKeyVersion: number | null = null;
  if (typeof encryptedPayload === 'string') {
    try {
      const kid = (JSON.parse(encryptedPayload) as { kid?: unknown }).kid;
      if (typeof kid === 'number' && Number.isSafeInteger(kid) && kid > 0) failedKeyVersion = kid;
    } catch { /* The encrypted payload itself was malformed. */ }
  }
  const retryAfterSeconds = Number(response?.headers?.['retry-after']);
  const retryAt = rateLimited ? Date.now() + Math.max(60, Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : 60) * 1000 : null;
  return {
    id: message.id,
    conversationId,
    senderId: message.sender_id ?? message.senderId ?? '',
    recipientId: message.recipient_id ?? message.recipientId ?? '',
    text: rateLimited
      ? '[Key sync is temporarily busy. Wait a minute, then retry this conversation.]'
      : '[Unable to decrypt this message on this device. The encryption key may not be available yet. Try opening this conversation on another trusted device, then retry.]',
    messageType: 'system',
    systemType: 'decrypt_failed',
    systemData: { encryptedVersion, keyVersion: failedKeyVersion, keySyncRateLimited: rateLimited, retryAt },
    attachments: null,
    nsfwTags: [],
    reactions: [],
    createdAt: normalizeCreatedAt(message),
    delivered: Boolean(message.delivered),
    read: false,
  };
}

export interface DMPinnedEntry {
  messageId: string;
  pinnedBy: string;
  pinnedAt: number;
  message: DMMessage;
}

interface ServerDMPin {
  messageId: string;
  pinnedBy: string;
  pinnedAt: number;
  message: ServerDMMessage | null;
}

const pinFetchSeq = new Map<string, number>();
const messageFetchSeq = new Map<string, number>();

// Guards the decrypt-failure refetch: without it a conversation whose keys
// never arrive refetches every 1.2s forever, exhausting the per-device DM
// rate limit and 429ing all other DM traffic.
const decryptRetryAt = new Map<string, number>();
const DECRYPT_RETRY_MIN_GAP_MS = 60 * 1000;

export interface DMState {
  conversations: DMConversation[];
  messages: Record<string, DMMessage[]>;
  loading: Record<string, boolean>;
  latestPageStatus: Partial<Record<string, 'ready' | 'error'>>;
  hasMore: Record<string, boolean>;
  oldestCursor: Record<string, number | null>;
  activeConversationId: string | null;
  typingByConversation: Record<string, string[]>;
  setConversations: (list: DMConversation[]) => void;
  upsertConversation: (conversation: DMConversation) => void;
  setMessages: (conversationId: string, messages: DMMessage[]) => void;
  appendMessage: (conversationId: string, message: DMMessage) => void;
  appendServerMessage: (message: ServerDMMessage) => Promise<void>;
  fetchConversations: () => Promise<void>;
  respondToRequest: (otherUserId: string, decision: 'accept' | 'decline') => Promise<void>;
  fetchMessages: (conversationId: string, before?: number) => Promise<void>;
  releaseMessages: (conversationId: string) => void;
  sendMessage: (conversationId: string, text: string, attachments?: DmLocalAttachment[], options?: { voiceExpiresAt?: number | null }) => Promise<boolean>;
  markAsRead: (conversationId: string) => Promise<void>;
  applyUnreadSummary: (dmByConversation: Record<string, number>) => void;
  setActiveConversationId: (conversationId: string | null) => void;
  setTypingByOtherUserId: (otherUserId: string, typing: boolean) => void;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  applyReactionUpdate: (messageId: string, reactions: DMReaction[]) => void;
  pinsByConversation: Record<string, DMPinnedEntry[]>;
  fetchPins: (conversationId: string) => Promise<void>;
  pinMessage: (messageId: string) => Promise<void>;
  unpinMessage: (messageId: string) => Promise<void>;
  applyPinUpdate: (payload: { conversationId: string; messageId: string; pinned: boolean }) => void;
  editMessage: (messageId: string, nextText: string) => Promise<void>;
  deleteMessage: (messageId: string) => Promise<void>;
  removeMessageLocal: (messageId: string) => void;
}

const dmTypingExpiry = new Map<string, ReturnType<typeof setTimeout>>();

export const useDMStore = create<DMState>((set, get) => ({
  conversations: [],
  messages: {},
  loading: {},
  latestPageStatus: {},
  hasMore: {},
  oldestCursor: {},
  activeConversationId: null,
  typingByConversation: {},

  setConversations: (list) => set({ conversations: list }),

  upsertConversation: (conversation) =>
    set((s) => {
      const idx = s.conversations.findIndex((c) => c.id === conversation.id);
      if (idx === -1) {
        return {
          conversations: [conversation, ...s.conversations].sort((a, b) => b.lastMessageAt - a.lastMessageAt),
        };
      }
      const next = [...s.conversations];
      next[idx] = conversation;
      return { conversations: next.sort((a, b) => b.lastMessageAt - a.lastMessageAt) };
    }),

  setMessages: (id, messages) =>
    set((s) => ({ messages: { ...s.messages, [id]: messages } })),

  appendMessage: (id, message) =>
    set((s) => {
      const existing = s.messages[id] ?? [];
      if (existing.some((m) => m.id === message.id)) return s;
      return { messages: { ...s.messages, [id]: [...existing, message] } };
    }),

  appendServerMessage: async (message) => {
    const conversationId = message.conversation_id ?? message.conversationId;
    if (!conversationId) return;
    try {
      const auth = useAuthStore.getState();
      const dmMessage = await mapServerMessage(message, conversationId, auth.user?.id);
      const currentUserId = auth.user?.id;
      const isActiveConversation = get().activeConversationId === dmMessage.conversationId;

      set((s) => {
        const existing = s.messages[dmMessage.conversationId] ?? [];
        if (existing.some((entry) => entry.id === dmMessage.id)) return s;
        return {
          messages: {
            ...s.messages,
            [dmMessage.conversationId]: [...existing, dmMessage],
          },
        };
      });

      set((s) => {
        const existing = s.conversations.find((c) => c.id === dmMessage.conversationId);
        const otherUserId = dmMessage.senderId === currentUserId ? dmMessage.recipientId : dmMessage.senderId;
        const nextConversation: DMConversation = existing
          ? {
              ...existing,
              lastMessageAt: dmMessage.createdAt,
              // Central notification summary owns durable DM unread counts.
              unreadCount: isActiveConversation ? 0 : existing.unreadCount,
            }
          : {
              id: dmMessage.conversationId,
              otherUserId,
              otherUsername: otherUserId || 'Unknown',
              otherDisplayName: otherUserId || null,
              otherAvatar: null,
              lastMessageAt: dmMessage.createdAt,
              unreadCount: 0,
            };
        const conversations = existing
          ? s.conversations.map((c) => (c.id === dmMessage.conversationId ? nextConversation : c))
          : [nextConversation, ...s.conversations];
        return {
          conversations: conversations.sort((a, b) => b.lastMessageAt - a.lastMessageAt),
          typingByConversation: isActiveConversation
            ? { ...s.typingByConversation, [dmMessage.conversationId]: [] }
            : s.typingByConversation,
        };
      });

      if (!get().conversations.find((c) => c.id === dmMessage.conversationId)) {
        void get().fetchConversations();
      }
    } catch {
      // Ignore undecryptable socket events; a reload will retry from history.
    }
  },

  fetchConversations: async () => {
    const session = captureAccountSession();
    try {
      const res = await createAuthenticatedApi().get<DMConversation[]>('/api/dms/conversations');
      if (!session.isCurrent()) return;
      usePresenceStore.getState().upsertCentral(
        res.data
          .filter((conversation) => conversation.otherStatus)
          .map((conversation) => ({
            userId: conversation.otherUserId,
            status: conversation.otherStatus!,
            clients: conversation.otherClients ?? [],
          })),
      );
      set((s) => {
        const localMap = new Map(s.conversations.map((c) => [c.id, c]));
        return {
          conversations: res.data.map((serverConvo) => {
            const local = localMap.get(serverConvo.id);
            // Central notification summary will hydrate unread counts separately;
            // never resurrect stale server/local DM counters during list refresh.
            return {
              ...serverConvo,
              unreadCount: serverConvo.conversationKind === 'official_system'
                ? (serverConvo.unreadCount ?? 0)
                : (local?.unreadCount ?? 0),
            };
          }),
        };
      });
    } catch {
      // silently ignore — list stays empty
    }
  },

  respondToRequest: async (otherUserId, decision) => {
    const session = captureAccountSession();
    await createAuthenticatedApi().post(`/api/dms/requests/${encodeURIComponent(otherUserId)}/${decision}`);
    if (session.isCurrent()) await get().fetchConversations();
  },

  fetchMessages: async (conversationId, before) => {
    if (get().loading[conversationId]) return;
    if (before && get().hasMore[conversationId] === false) return;
    const conversation = get().conversations.find((c) => c.id === conversationId);
    if (!conversation) return;
    const session = captureAccountSession();
    const fetchSeq = (messageFetchSeq.get(conversationId) ?? 0) + 1;
    messageFetchSeq.set(conversationId, fetchSeq);
    const isCurrentFetch = () => messageFetchSeq.get(conversationId) === fetchSeq && session.isCurrent();
    set((s) => ({ loading: { ...s.loading, [conversationId]: true } }));
    try {
      if (conversation.conversationKind !== 'official_system') {
        void (async () => {
          const manifest = await fetchDMKeyManifest(conversationId);
          if (isCurrentFetch() && manifest.activeKeyVersion != null) {
            const secret = await getLocalConversationSecret(conversationId, manifest.activeKeyVersion);
            if (secret && isCurrentFetch()) scheduleTrustedDeviceKeySync(conversationId, manifest.activeKeyVersion, secret);
          }
        })().catch(() => {});
      }
      const limit = 50;
      const params: Record<string, unknown> = { limit };
      if (before) params.before = before;
      const fetchPage = async () => {
        const { data } = await createAuthenticatedApi().get<{ messages: ServerDMMessage[]; conversationId: string }>(
          `/api/dms/${conversation.otherUserId}/messages`, { params },
        );
        const messages: DMMessage[] = [];
        const loadSecretOnce = createDMKeyBatchLoader((id, keyVersion) => {
          if (!isCurrentFetch()) return Promise.reject(new Error('DM fetch cancelled'));
          return loadConversationSecretForCurrentDevice(id, keyVersion);
        });
        for (const message of data.messages) {
          if (!isCurrentFetch()) return null;
          try {
            messages.push(await mapServerMessage(message, data.conversationId, session.user?.id, loadSecretOnce));
          } catch (cause) {
            messages.push(mapDMDecryptFailure(message, data.conversationId, cause));
          }
        }
        return { messages, hasMore: data.messages.length >= limit };
      };

      let page = await fetchPage();
      if (!page || !isCurrentFetch()) return;
      const canRetry = page.messages.some((message) => message.systemType === 'decrypt_failed' && !message.systemData?.keySyncRateLimited);
      if (canRetry && !before && Date.now() - (decryptRetryAt.get(conversationId) ?? 0) > DECRYPT_RETRY_MIN_GAP_MS) {
        // A wrapped key may arrive moments after the first fetch. Keep the
        // first page pending until that automatic retry has settled.
        await new Promise<void>((resolve) => setTimeout(resolve, 1200));
        if (!isCurrentFetch()) return;
        decryptRetryAt.set(conversationId, Date.now());
        page = await fetchPage().catch(() => null) ?? page;
      }
      if (!isCurrentFetch()) return;
      const next = mergeDMMessagePage(get().messages[conversationId] ?? [], page.messages, Boolean(before));
      const oldestCreatedAt = next[0]?.createdAt ?? null;
      set((s) => ({
        messages: { ...s.messages, [conversationId]: next },
        loading: { ...s.loading, [conversationId]: false },
        latestPageStatus: before ? s.latestPageStatus : { ...s.latestPageStatus, [conversationId]: 'ready' },
        hasMore: { ...s.hasMore, [conversationId]: page.hasMore },
        oldestCursor: { ...s.oldestCursor, [conversationId]: oldestCreatedAt },
      }));
      void import('@/stores/notificationStore').then(({ useNotificationStore }) => {
        if (session.isCurrent()) useNotificationStore.getState().hydrateDmPreviews();
      }).catch(() => {});
    } catch {
      if (!before && isCurrentFetch() && get().latestPageStatus[conversationId] !== 'ready') {
        set((s) => ({ latestPageStatus: { ...s.latestPageStatus, [conversationId]: 'error' } }));
      }
    } finally {
      if (messageFetchSeq.get(conversationId) === fetchSeq && get().loading[conversationId]) {
        set((s) => ({ loading: { ...s.loading, [conversationId]: false } }));
      }
    }
  },

  releaseMessages: (conversationId) => {
    messageFetchSeq.set(conversationId, (messageFetchSeq.get(conversationId) ?? 0) + 1);
    set((s) => {
      const messages = { ...s.messages };
      const loading = { ...s.loading };
      const latestPageStatus = { ...s.latestPageStatus };
      const hasMore = { ...s.hasMore };
      const oldestCursor = { ...s.oldestCursor };
      delete messages[conversationId];
      delete loading[conversationId];
      delete latestPageStatus[conversationId];
      delete hasMore[conversationId];
      delete oldestCursor[conversationId];
      return { messages, loading, latestPageStatus, hasMore, oldestCursor };
    });
  },

  markAsRead: async (conversationId) => {
    try {
      await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/mark-read`, {});
    } catch {
      // best-effort; local state still clears immediately
    }
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversationId ? { ...c, unreadCount: 0 } : c
      ),
      messages: {
        ...s.messages,
        ...(s.messages[conversationId]
          ? { [conversationId]: s.messages[conversationId].map((m) => ({ ...m, read: true })) }
          : {}),
      },
    }));
  },

  applyUnreadSummary: (dmByConversation) =>
    set((s) => ({
      conversations: s.conversations.map((conversation) => ({
        ...conversation,
        unreadCount: conversation.conversationKind === 'official_system'
          ? conversation.unreadCount
          : (dmByConversation[conversation.id] ?? 0),
      })),
    })),

  sendMessage: async (conversationId, text, attachments, options) => {
    const convo = get().conversations.find((c) => c.id === conversationId);
    if (!convo) {
      debugLog('dmStore', 'send-failed', { conversationId, reason: 'conversation-not-loaded' });
      throw new Error('Conversation is not loaded. Reopen it and try again.');
    }
    if (convo.readOnly || convo.conversationKind === 'official_system') throw new Error('This conversation is read-only.');
    const auth = captureAccountSession();
    const api = createAuthenticatedApi();
    if (!canSendDM(convo, useBlockedUsersStore.getState().isBlocked(convo.otherUserId))) throw new Error('This conversation is not accepting messages.');
    const files = attachments ?? [];
    const encryptedTempFiles: ExpoFile[] = [];
    let sendAttempted = false;
    let acceptedByServer = false;
    try {
      const provisioned = await getConversationSecretForSend(convo.id);
      if (!provisioned) throw new Error('V3 messaging is not ready. Both participants need approved, updated devices before sending.');
      const encryptedPayload = await encryptDMV2(text, provisioned.secret, convo.id, provisioned.keyVersion);
      const manifest = await fetchDMKeyManifest(convo.id);
      if (files.length > 0 && manifest.attachmentEncryptionV1Enabled !== true) {
        throw new Error('Encrypted DM attachments are not enabled yet. Your file was not uploaded.');
      }
      const encryptAttachments = files.length > 0;
      if (encryptAttachments) {
        if (manifest.activeKeyVersion !== provisioned.keyVersion) {
          throw new Error('The DM key changed. Retry the file send.');
        }
        const senderDeviceId = await getLocalDeviceId();
        if (!auth.isCurrent()) throw new Error('Account changed. Please retry from the current account.');
        const senderUserId = auth.user?.id;
        const activeKeyHolders = manifest.devices.filter((device) =>
          device.dmTrustState === 'trusted' && Boolean(device.dmPublicKey)
          && device.hasWrappedKeyVersions?.includes(provisioned.keyVersion)
        );
        const sendingHolder = activeKeyHolders.find((device) => device.id === senderDeviceId && device.userId === senderUserId);
        if (!senderUserId || !sendingHolder
          || ![senderUserId, convo.otherUserId].every((userId) => activeKeyHolders.some((device) => device.userId === userId))
          || activeKeyHolders.some((device) => device.userId !== senderUserId && device.userId !== convo.otherUserId)) {
          throw new Error('Both participants and this device need the active DM key before encrypted files can be sent.');
        }
        if (!sendingHolder.dmAttachmentE2eeV1) {
          throw new Error('This device needs an update before it can send encrypted files.');
        }
        if (!activeKeyHolders.some((device) => device.userId === convo.otherUserId && device.dmAttachmentE2eeV1)) {
          throw new Error('The other participant needs an updated trusted device before encrypted files can be sent.');
        }
      }
      const previewTargets = manifest.devices.filter((device) =>
        device.userId === convo.otherUserId && device.dmTrustState === 'trusted' && device.pushCapable && device.notificationPublicKey
      );
      // Replies carry a [[crdmctx:…]] envelope; previews show only the reply's own text.
      const previewText = dmContextPreviewText(text);
      const safetyMetadata = buildSafetyMessageMetadata(text);
      const notificationPreviewEnvelopes = manifest.activeSuite === 'v3' ? [] : (await Promise.all(previewTargets.map((device) =>
        encryptNotificationPreviewForDevice(device, {
          type: 'dm_message',
          conversationId: convo.id,
          senderId: auth.user?.id,
          senderDisplayName: formatNotificationSenderName(auth.user),
          preview: previewText,
          createdAt: Math.floor(Date.now() / 1000),
        })
      ))).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

      let res;
      if (files.length > 0) {
        const formData = new FormData();
        formData.append('encryptedPayload', encryptedPayload);
        formData.append('safetyMetadata', JSON.stringify(safetyMetadata));
        formData.append('notificationPreviewEnvelopes', JSON.stringify(notificationPreviewEnvelopes));
        const attachmentIds: string[] = [];
        for (const file of files) {
          const encrypted = await encryptDmAttachment(file, provisioned.secret, convo.id, provisioned.keyVersion);
          encryptedTempFiles.push(encrypted.file);
          attachmentIds.push(encrypted.attachmentId);
          appendFormDataFile(formData, 'attachment', { uri: encrypted.file.uri, name: encrypted.file.name, type: 'application/octet-stream' });
        }
        if (encryptAttachments) {
          formData.append('attachmentEncryptionVersion', '1');
          formData.append('attachmentIds', JSON.stringify(attachmentIds));
        }
        const nsfwTags = files.some((file) => file.isNsfw) ? ['nsfw'] : [];
        if (nsfwTags.length > 0) formData.append('nsfwTags', JSON.stringify(nsfwTags));
        if (options?.voiceExpiresAt != null) formData.append('voiceExpiresAt', String(options.voiceExpiresAt));
        if (!auth.isCurrent()) throw new Error('Account changed. Please retry from the current account.');
        sendAttempted = true;
        res = await api.post<ServerDMMessage>(
          `/api/dms/${convo.otherUserId}/send`,
          formData,
          { headers: { 'Content-Type': 'multipart/form-data' } },
        );
      } else {
        if (!auth.isCurrent()) throw new Error('Account changed. Please retry from the current account.');
        sendAttempted = true;
        res = await api.post<ServerDMMessage>(`/api/dms/${convo.otherUserId}/send`, {
          encryptedPayload,
          notificationPreviewEnvelopes,
          safetyMetadata,
        });
      }
      acceptedByServer = true;
      if (!auth.isCurrent()) return true;
      const dmMessage = await mapServerMessage(res.data, convo.id, auth.user?.id);
      if (!auth.isCurrent()) return true;
      get().appendMessage(dmMessage.conversationId, dmMessage);
      await get().fetchConversations();
      return true;
    } catch (err: unknown) {
      const status = err && typeof err === 'object' && 'response' in err
        ? (err as { response?: { status?: number; data?: unknown } }).response?.status
        : undefined;
      debugLog('dmStore', acceptedByServer ? 'send-local-sync-failed' : 'send-failed', {
        conversationId,
        status,
        message: err instanceof Error ? err.message : String(err),
        stackHead: err instanceof Error ? err.stack?.split('\n').slice(0, 3).join(' | ') : undefined,
      });
      if (acceptedByServer) {
        if (auth.isCurrent()) void get().fetchMessages(convo.id).catch(() => {});
        return true;
      }
      if (sendAttempted && status === undefined) {
        throw new Error('Delivery could not be confirmed. Check this conversation before trying again.');
      }
      throw dmWriteError(err, 'Your message could not be delivered. Please retry.');
    } finally {
      for (const file of encryptedTempFiles) { try { file.delete(); } catch { /* Cache cleanup is best effort. */ } }
    }
  },

  setActiveConversationId: (conversationId) => set({ activeConversationId: conversationId }),

  setTypingByOtherUserId: (otherUserId, typing) =>
    set((s) => {
      const conversation = s.conversations.find((c) => c.otherUserId === otherUserId);
      const conversationId = conversation?.id ?? s.activeConversationId;
      if (!conversationId) return s;
      // Typers re-send start every ~2.5s; clear after 6s of silence in case the stop was lost.
      clearTimeout(dmTypingExpiry.get(otherUserId));
      if (typing) {
        dmTypingExpiry.set(otherUserId, setTimeout(() => useDMStore.getState().setTypingByOtherUserId(otherUserId, false), 6000));
      }
      return {
        typingByConversation: {
          ...s.typingByConversation,
          [conversationId]: typing ? [otherUserId] : [],
        },
      };
    }),

  toggleReaction: async (messageId, emoji) => {
    try {
      const res = await createAuthenticatedApi().post<{ reactions?: unknown }>(`/api/dms/${messageId}/reactions`, {
        emoji,
      });
      const currentUserId = useAuthStore.getState().user?.id;
      const reactions = normalizeDmReactions(res.data?.reactions, currentUserId);
      get().applyReactionUpdate(messageId, reactions);
    } catch {
      // ignore
    }
  },

  pinsByConversation: {},

  fetchPins: async (conversationId) => {
    // Bumped by unpin events too, so a stale in-flight fetch can't resurrect
    // a pin that was removed while the request was outstanding.
    const seq = (pinFetchSeq.get(conversationId) ?? 0) + 1;
    pinFetchSeq.set(conversationId, seq);
    try {
      const res = await createAuthenticatedApi().get<{ pins?: ServerDMPin[] }>(
        `/api/dms/conversations/${conversationId}/pins`,
      );
      const auth = useAuthStore.getState();
      const entries: DMPinnedEntry[] = [];
      for (const pin of res.data?.pins ?? []) {
        if (!pin?.message) continue;
        let message: DMMessage;
        try {
          message = await mapServerMessage(pin.message, conversationId, auth.user?.id);
        } catch {
          // Text is the only field inside the encrypted body; keep server metadata.
          message = {
            id: pin.message.id,
            conversationId,
            senderId: pin.message.sender_id ?? '',
            recipientId: pin.message.recipient_id ?? '',
            text: '(unable to decrypt)',
            messageType: normalizeDmMessageType(pin.message),
            systemType: pin.message.system_type ?? pin.message.systemType ?? null,
            systemData: normalizeSystemData(pin.message),
            attachmentUrl: pin.message.attachment_url ?? null,
            attachmentType: pin.message.attachment_type ?? null,
            attachmentSize: pin.message.attachment_size ?? null,
            attachmentName: pin.message.attachment_name ?? null,
            attachments: normalizeAttachments(pin.message),
            nsfwTags: normalizeNsfwTags(pin.message),
            reactions: normalizeDmReactions(pin.message.reactions, auth.user?.id),
            createdAt: normalizeCreatedAt(pin.message),
            delivered: true,
            read: true,
            voiceExpiresAt: pin.message.voice_expires_at ?? null,
            editedAt: pin.message.edited_at ? Number(pin.message.edited_at) * 1000 : null,
          };
        }
        entries.push({ messageId: pin.messageId, pinnedBy: pin.pinnedBy, pinnedAt: pin.pinnedAt, message });
      }
      if (pinFetchSeq.get(conversationId) !== seq) return;
      set((s) => ({ pinsByConversation: { ...s.pinsByConversation, [conversationId]: entries } }));
    } catch {
      // best-effort; sheet shows the last known list
    }
  },

  pinMessage: async (messageId) => {
    // Local state syncs via the dm:pin:update broadcast (echoed to the sender too).
    try {
      await createAuthenticatedApi().put(`/api/dms/${messageId}/pin`, {});
    } catch {
      // ignore
    }
  },

  unpinMessage: async (messageId) => {
    try {
      await createAuthenticatedApi().delete(`/api/dms/${messageId}/pin`);
    } catch {
      // ignore
    }
  },

  applyPinUpdate: ({ conversationId, messageId, pinned }) => {
    if (pinned) {
      // Payload carries no message content; refresh the conversation's pin list.
      void get().fetchPins(conversationId);
      return;
    }
    pinFetchSeq.set(conversationId, (pinFetchSeq.get(conversationId) ?? 0) + 1);
    set((s) => {
      const existing = s.pinsByConversation[conversationId];
      if (!existing) return s;
      return {
        pinsByConversation: {
          ...s.pinsByConversation,
          [conversationId]: existing.filter((entry) => entry.messageId !== messageId),
        },
      };
    });
  },

  applyReactionUpdate: (messageId, reactions) => {
    const normalized = normalizeDmReactions(reactions, useAuthStore.getState().user?.id);
    set((s) => {
      const next = { ...s.messages };
      let found = false;
      for (const conversationId of Object.keys(next)) {
        const idx = next[conversationId].findIndex((message) => message.id === messageId);
        if (idx === -1) continue;
        const updatedMessages = [...next[conversationId]];
        updatedMessages[idx] = { ...updatedMessages[idx], reactions: normalized };
        next[conversationId] = updatedMessages;
        found = true;
        break;
      }
      if (!found) return s;
      return { messages: next };
    });
  },

  editMessage: async (messageId, nextText) => {
    const trimmed = nextText.trim();
    if (!trimmed) return;

    let targetMessage: DMMessage | null = null;
    for (const conversationId of Object.keys(get().messages)) {
      const found = get().messages[conversationId].find((message) => message.id === messageId);
      if (found) {
        targetMessage = found;
        break;
      }
    }
    if (!targetMessage) return;

    try {
      const provisioned = await getConversationSecretForSend(targetMessage.conversationId);
      if (!provisioned) throw new Error('Secure messaging is not ready. Both participants need an approved device before editing.');
      const encryptedPayload = await encryptDMV2(trimmed, provisioned.secret, targetMessage.conversationId, provisioned.keyVersion);
      await createAuthenticatedApi().patch(`/api/dms/${messageId}`, { encryptedPayload });

      set((s) => {
        const next = { ...s.messages };
        for (const conversationId of Object.keys(next)) {
          const idx = next[conversationId].findIndex((message) => message.id === messageId);
          if (idx === -1) continue;
          const updatedMessages = [...next[conversationId]];
          updatedMessages[idx] = { ...updatedMessages[idx], text: trimmed };
          next[conversationId] = updatedMessages;
          break;
        }
        return { messages: next };
      });
    } catch (error) {
      throw dmWriteError(error, 'This message could not be edited. Please retry.');
    }
  },

  deleteMessage: async (messageId) => {
    try {
      await createAuthenticatedApi().delete(`/api/dms/${messageId}`);
      get().removeMessageLocal(messageId);
    } catch {
      // ignore
    }
  },

  removeMessageLocal: (messageId) =>
    set((s) => {
      const next = { ...s.messages };
      for (const conversationId of Object.keys(next)) {
        next[conversationId] = next[conversationId].filter((message) => message.id !== messageId);
      }
      return { messages: next };
    }),
}));
