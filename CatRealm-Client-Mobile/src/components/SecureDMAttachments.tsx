import { useCallback, useEffect, useRef, useState } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { getRandomBytes } from 'expo-crypto';
import type { DMMessage, MessageAttachment } from '@/types';
import { Text, Pressable } from '@/components';
import { useTheme } from '@/theme';
import { AUTH_BASE } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { loadConversationSecretForCurrentDevice } from '@/lib/dmKeyStore';
import { decryptDmAttachment, decryptDmAttachmentManifest, DM_ATTACHMENT_METADATA_PROBE_BYTES } from '@/lib/dmAttachmentCrypto';
import { captureAccountSession } from '@/lib/accountSession';
import { releaseDmMediaFile, retainDmMediaFile, retainDmMediaForViewer } from '@/lib/ephemeralDmMedia';
import { useUIStore } from '@/stores/uiStore';
import { observeViewInWindow } from '@/lib/viewportVisibility';

type OpenedAttachment = { file: File; name: string; mime: string; isCurrent: () => boolean };
const AUTO_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const AUTO_CIPHER_MAX_BYTES = AUTO_IMAGE_MAX_BYTES + 64 * 1024;
const MAX_CONCURRENT_AUTO_IMAGES = 2;
let activeAutoImages = 0;
const waitingAutoImages: Array<(release: () => void) => void> = [];

function autoImageRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waitingAutoImages.shift();
    if (next) next(autoImageRelease());
    else activeAutoImages--;
  };
}

async function acquireAutoImageSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw new Error('Image preview cancelled');
  if (activeAutoImages < MAX_CONCURRENT_AUTO_IMAGES) {
    activeAutoImages++;
    return autoImageRelease();
  }
  return new Promise<() => void>((resolve, reject) => {
    const onAbort = () => {
      const index = waitingAutoImages.indexOf(onReady);
      if (index >= 0) waitingAutoImages.splice(index, 1);
      reject(new Error('Image preview cancelled'));
    };
    const onReady = (release: () => void) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) { release(); reject(new Error('Image preview cancelled')); }
      else resolve(release);
    };
    waitingAutoImages.push(onReady);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function mediaKind(mime: string): 'image' | 'video' | null {
  if (/^image\/(?:jpeg|png|webp|gif|avif)$/i.test(mime)) return 'image';
  if (/^video\/(?:mp4|webm)$/i.test(mime)) return 'video';
  return null;
}

async function previewOpened(opened: OpenedAttachment): Promise<void> {
  const kind = mediaKind(opened.mime);
  if (kind) {
    retainDmMediaForViewer(opened.file);
    useUIStore.getState().openMediaViewer(opened.file.uri, opened.name, [{
      url: opened.file.uri, name: opened.name, kind, decryptedLocal: true, mime: opened.mime,
    }]);
  } else {
    const canPreview = await opened.file.canPreview({ mimeType: opened.mime });
    if (canPreview) await opened.file.preview({ title: opened.name, mimeType: opened.mime });
  }
}

function signedUrl(value: string): string {
  const resolved = new URL(value, AUTH_BASE);
  if (resolved.origin !== new URL(AUTH_BASE).origin || !resolved.pathname.startsWith('/uploads/dms/')) {
    throw new Error('Invalid Central attachment URL');
  }
  return resolved.toString();
}

function randomSuffix(): string {
  return Array.from(getRandomBytes(8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function EncryptedFileCard({ message, attachment, isVisible }: { message: DMMessage; attachment: MessageAttachment; isVisible: boolean }) {
  const theme = useTheme();
  const cardRef = useRef<View>(null);
  const [cardVisible, setCardVisible] = useState(false);
  const accountId = useAuthStore((state) => state.user?.id);
  const accountToken = useAuthStore((state) => state.token);
  const accountSyncKey = useAuthStore((state) => state.syncKey);
  const [opened, setOpened] = useState<OpenedAttachment | null>(null);
  const openedRef = useRef<OpenedAttachment | null>(null);
  const mountedRef = useRef(false);
  const visibleRef = useRef(false);
  const busyRef = useRef(false);
  const autoAttemptedRef = useRef(false);
  const autoAttemptCountRef = useRef(0);
  const autoProbeCompletedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expired = typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt;
  const actuallyVisible = isVisible && cardVisible;
  const currentOpened = opened?.isCurrent() ? opened : null;
  useEffect(() => {
    if (!isVisible) { setCardVisible(false); return; }
    return observeViewInWindow(() => cardRef.current, (next) => setCardVisible((previous) => previous === next ? previous : next));
  }, [isVisible]);
  const clearOpened = useCallback(() => {
    const previous = openedRef.current;
    openedRef.current = null;
    if (previous) releaseDmMediaFile(previous.file.uri);
    if (mountedRef.current) setOpened(null);
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearOpened();
    };
  }, [clearOpened]);
  useEffect(() => {
    if (opened && !opened.isCurrent()) {
      if (useUIStore.getState().mediaViewerUrl === opened.file.uri) useUIStore.getState().closeMediaViewer();
      clearOpened();
    }
  }, [accountId, accountToken, accountSyncKey, opened, clearOpened]);

  const decryptAndOpen = useCallback(async (automatic = false) => {
    if (busyRef.current || (typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt)) return;
    const previous = openedRef.current;
    if (previous?.isCurrent()) {
      if (!automatic) {
        try { await previewOpened(previous); }
        catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not open attachment'); }
      }
      return;
    }
    if (previous) clearOpened();
    busyRef.current = true;
    setBusy(true);
    if (!automatic) setError(null);
    let downloaded: File | null = null;
    let destination: File | null = null;
    try {
      if (!attachment.attachmentId || !Number.isInteger(attachment.keyVersion) || !attachment.url) {
        throw new Error('Encrypted attachment metadata is missing');
      }
      const session = captureAccountSession();
      if (!session.user?.id) throw new Error('Sign in to open this attachment');
      const assertCurrent = () => {
        if (!mountedRef.current || !session.isCurrent() || (automatic && !visibleRef.current)) throw new Error('Account or view changed while opening attachment');
      };
      const secret = await loadConversationSecretForCurrentDevice(message.conversationId, attachment.keyVersion!);
      assertCurrent();
      if (!secret) throw new Error('This device does not have this DM key');
      destination = new File(Paths.cache, `${attachment.attachmentId}-${randomSuffix()}.crdme`);
      downloaded = await File.downloadFileAsync(signedUrl(attachment.url), destination);
      assertCurrent();
      const plaintext = await decryptDmAttachment(downloaded, secret, message.conversationId, attachment.attachmentId, attachment.keyVersion!);
      if (!mountedRef.current || !session.isCurrent() || (automatic && !visibleRef.current)) {
        try { plaintext.file.delete(); } catch { /* Cache cleanup is best effort. */ }
        throw new Error('Account or view changed while opening attachment');
      }
      const next = { file: plaintext.file, name: plaintext.name, mime: plaintext.mime, isCurrent: session.isCurrent };
      retainDmMediaFile(plaintext.file);
      openedRef.current = next;
      setOpened(next);
      if (!automatic) await previewOpened(next);
    } catch (caught) {
      if (!automatic && mountedRef.current) setError(caught instanceof Error ? caught.message : 'Could not open encrypted attachment');
    } finally {
      try { downloaded?.delete(); } catch { /* Ciphertext cleanup is best effort. */ }
      try { destination?.delete(); } catch { /* Partial downloads also need cleanup. */ }
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [attachment.attachmentId, attachment.keyVersion, attachment.url, clearOpened, message.conversationId, message.voiceExpiresAt]);

  useEffect(() => {
    visibleRef.current = actuallyVisible;
    if (!actuallyVisible) {
      // FlatList may toggle viewability at the edge of the viewport. Keep the
      // preview until row unmount rather than repeatedly downloading it.
      // An interrupted range probe gets one retry on reentry.
      if (!openedRef.current && !autoProbeCompletedRef.current && autoAttemptCountRef.current < 2) autoAttemptedRef.current = false;
      return;
    }
    if (autoAttemptedRef.current || openedRef.current || busyRef.current || message.nsfwTags?.length || expired
      || !attachment.attachmentId || !Number.isInteger(attachment.keyVersion) || !attachment.url) return;
    autoAttemptedRef.current = true;
    autoAttemptCountRef.current++;
    const controller = new AbortController();
    void (async () => {
      try {
        const session = captureAccountSession();
        const secret = await loadConversationSecretForCurrentDevice(message.conversationId, attachment.keyVersion!);
        if (!secret || !mountedRef.current || !visibleRef.current || !session.isCurrent() || controller.signal.aborted) return;
        // Central supports byte ranges. Never fall back to a full-file fetch here:
        // the encrypted manifest is needed to distinguish images from WebM.
        const response = await fetch(signedUrl(attachment.url!), {
          headers: { Range: `bytes=0-${DM_ATTACHMENT_METADATA_PROBE_BYTES - 1}`, 'Accept-Encoding': 'identity' },
          signal: controller.signal,
        });
        const range = response.headers.get('Content-Range');
        const match = range?.match(/^bytes 0-(\d+)\/(\d+)$/i);
        if (response.status !== 206 || !match || Number(match[1]) >= DM_ATTACHMENT_METADATA_PROBE_BYTES) {
          controller.abort();
          return;
        }
        const cipherSize = Number(match[2]);
        if (!Number.isSafeInteger(cipherSize) || cipherSize < Number(match[1]) + 1) {
          controller.abort();
          return;
        }
        const contentLength = Number(response.headers.get('Content-Length'));
        if (!Number.isInteger(contentLength) || contentLength !== Number(match[1]) + 1) {
          controller.abort();
          return;
        }
        const prefix = new Uint8Array(await response.arrayBuffer());
        if (prefix.length !== Number(match[1]) + 1 || !mountedRef.current || !visibleRef.current || !session.isCurrent() || controller.signal.aborted) return;
        const manifest = decryptDmAttachmentManifest(prefix, secret, message.conversationId, attachment.attachmentId!, attachment.keyVersion!);
        autoProbeCompletedRef.current = true;
        if (mediaKind(manifest.mime) === 'image' && manifest.size <= AUTO_IMAGE_MAX_BYTES && cipherSize <= AUTO_CIPHER_MAX_BYTES) {
          const releaseSlot = await acquireAutoImageSlot(controller.signal);
          try {
            if (mountedRef.current && visibleRef.current && session.isCurrent() && !controller.signal.aborted) await decryptAndOpen(true);
          } finally { releaseSlot(); }
        }
      } catch { /* Manual opening remains available when range probing is unsupported. */ }
    })();
    return () => controller.abort();
  }, [attachment.attachmentId, attachment.keyVersion, attachment.url, clearOpened, decryptAndOpen, expired, actuallyVisible, message.conversationId, message.nsfwTags?.length]);

  const share = async () => {
    if (!currentOpened) return;
    try {
      if (!currentOpened.isCurrent()) throw new Error('Account changed. Open this attachment again.');
      if (typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt) throw new Error('Voice message expired');
      if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is unavailable on this device');
      if (!currentOpened.isCurrent()) throw new Error('Account changed. Open this attachment again.');
      await Sharing.shareAsync(currentOpened.file.uri, { mimeType: currentOpened.mime, dialogTitle: `Share decrypted ${currentOpened.name}` });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not share attachment');
    }
  };

  return (
    <View ref={cardRef} collapsable={false} style={{ marginTop: 8, borderWidth: 1, borderColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev2, borderRadius: 10, padding: 10 }}>
      <Text variant="caption" color={theme.colors.text}>🔒 End-to-end encrypted attachment</Text>
      {expired ? <Text variant="caption" color={theme.colors.text3} style={{ marginTop: 6 }}>Voice message expired</Text> : <>
        <Pressable onPress={() => void decryptAndOpen()} disabled={busy} style={{ marginTop: 6 }}>
          {currentOpened && mediaKind(currentOpened.mime) === 'image' ? (
            <ExpoImage source={{ uri: currentOpened.file.uri }} contentFit="contain" autoplay style={{ width: '100%', height: 180, borderRadius: 8 }} />
          ) : busy ? <ActivityIndicator size="small" /> : <Text variant="caption" color={theme.colors.accent}>{currentOpened ? `Open ${currentOpened.name}` : message.nsfwTags?.length ? 'Decrypt and reveal sensitive attachment' : 'Decrypt and open'}</Text>}
        </Pressable>
        {currentOpened && <Pressable onPress={share} style={{ marginTop: 6 }}><Text variant="caption" color={theme.colors.accent}>Share decrypted copy</Text></Pressable>}
      </>}
      {error && <Text variant="caption" color={theme.colors.danger} style={{ marginTop: 6 }}>{error}</Text>}
    </View>
  );
}

export function SecureDMAttachments({ message, isVisible = false }: { message: DMMessage; isVisible?: boolean }) {
  const attachments = message.attachments?.filter((attachment) => attachment.encrypted) ?? [];
  if (!attachments.length) return null;
  return <View>{attachments.map((attachment, index) => <EncryptedFileCard key={attachment.attachmentId ?? index} message={message} attachment={attachment} isVisible={isVisible} />)}</View>;
}
