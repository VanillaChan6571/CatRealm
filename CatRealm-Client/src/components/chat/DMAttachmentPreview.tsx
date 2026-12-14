import { useEffect, useRef, useState } from 'react';

function formatExpiryLabel(expiresAt: number): string {
  const diff = expiresAt - Date.now();
  if (diff <= 0) return 'Expiring soon';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `Deletes in ${mins}m`;
  const hours = Math.floor(diff / 3600000);
  if (hours < 24) return `Deletes in ${hours}h`;
  const days = Math.floor(diff / 86400000);
  return `Deletes in ${days}d`;
}

function ExpiryClockBadge({ expiresAt }: { expiresAt: number }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div className="relative flex items-center" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="text-yellow-400 cursor-default shrink-0">
        <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z" />
      </svg>
      {hovered && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 whitespace-nowrap rounded bg-bg-tooltip px-2 py-1 text-xs text-text-primary shadow-md pointer-events-none z-20">
          {formatExpiryLabel(expiresAt)}
        </div>
      )}
    </div>
  );
}
import type { DMMessage } from '../../types';
import { AudioPlayer } from './AudioPlayer';
import { useUIStore } from '../../stores/uiStore';
import { useContentSocialStore } from '../../stores/contentSocialStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { AutoSizingChatImage } from './AutoSizingChatImage';
import { InlineChatVideo } from './InlineChatVideo';
import type { MediaViewerPlayback } from '../../lib/chatMedia';
import { getNsfwSubtagLabels, shouldBlurAttachmentForNsfwTags } from '../../utils/nsfw';
import { loadConversationSecretForCurrentDevice } from '../../messaging/crypto/dmKeyStore';
import { decryptDmAttachment, decryptDmAttachmentMetadataPrefix, DM_ATTACHMENT_METADATA_PROBE_BYTES, type DecryptedDmAttachment } from '../../messaging/crypto/dmAttachmentCrypto';
import type { MessageAttachment } from '../../types';
import { useAuthStore } from '../../stores/authStore';
import { attachmentThumbnailUrl } from '../../lib/attachmentThumbnail';

type DMAttachmentPreviewProps = {
  message: DMMessage;
  authBase: string;
  senderUsername?: string | null;
  senderAvatarUrl?: string | null;
};

function resolveDmAttachmentUrl(authBase: string, attachmentUrl?: string | null) {
  if (!attachmentUrl) return null;
  if (/^https?:\/\//i.test(attachmentUrl)) return attachmentUrl;
  if (attachmentUrl.startsWith('/')) return `${authBase}${attachmentUrl}`;
  return `${authBase}/${attachmentUrl}`;
}

function getDmDisplayUrl(authBase: string, attachment: MessageAttachment, useThumbnail: boolean) {
  const source = attachmentThumbnailUrl(attachment, useThumbnail) ?? attachment.url;
  return resolveDmAttachmentUrl(authBase, source) ?? attachment.url;
}

export function formatDmAttachmentSize(bytes?: number | null) {
  if (!bytes || Number.isNaN(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function LegacyDMAttachmentPreview({
  message,
  authBase,
  senderUsername,
  senderAvatarUrl,
}: DMAttachmentPreviewProps) {
  const openModal = useUIStore((s) => s.openModal);
  const allowNsfw = useContentSocialStore((s) => s.allowNsfw);
  const nsfwLewds = useContentSocialStore((s) => s.nsfwLewds);
  const nsfwBlood = useContentSocialStore((s) => s.nsfwBlood);
  const nsfwGore = useContentSocialStore((s) => s.nsfwGore);
  const enableImageThumbnailing = useSettingsStore((s) => s.enableImageThumbnailing);
  const [mediaRevealed, setMediaRevealed] = useState(false);

  useEffect(() => {
    setMediaRevealed(false);
  }, [message.id]);

  // Gallery mode — multiple attachments
  const galleryItems = message.attachments && message.attachments.length > 1 ? message.attachments : null;
  if (galleryItems) {
    const galleryShouldBlur = !mediaRevealed && shouldBlurAttachmentForNsfwTags(
      message.nsfwTags,
      { allowNsfw, nsfwLewds, nsfwBlood, nsfwGore }
    );
    const galleryIsSpoilerOnly = !mediaRevealed && !!(message.nsfwTags?.includes('spoiler')) && (message.nsfwTags?.length ?? 0) === 1;
    const galleryNsfwSubtagLabels = getNsfwSubtagLabels(message.nsfwTags);
    const resolvedItems = galleryItems.map((att) => ({
      url: resolveDmAttachmentUrl(authBase, att.url) ?? att.url,
      displayUrl: getDmDisplayUrl(authBase, att, enableImageThumbnailing),
      type: att.type ?? att.mime ?? null,
      name: att.name ?? null,
      size: att.size ?? null,
      author: senderUsername ?? null,
      avatarUrl: senderAvatarUrl ?? null,
      createdAt: message.createdAt ? Math.floor(message.createdAt / 1000) : null,
    }));
    const openGallery = (startIndex: number) => {
      const { url: startUrl, type, name, size, author, avatarUrl, createdAt } = resolvedItems[startIndex];
      openModal('mediaViewer', {
        url: startUrl,
        type,
        name,
        size,
        author,
        avatarUrl,
        createdAt,
        items: resolvedItems,
        index: startIndex,
      });
    };
    return (
      <div className="mt-2 relative inline-block">
        <div className="flex flex-wrap gap-2">
        {resolvedItems.map((item, i) => {
          const isImg = (item.type || '').startsWith('image/') || /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(item.url);
          const isVid = (item.type || '').startsWith('video/');
          return (
            <div key={i} className="relative shrink-0">
              {isImg ? (
                <img
                  src={item.displayUrl}
                  alt={item.name ?? 'Image'}
                  className={`w-32 h-24 object-cover rounded-lg border border-border cursor-zoom-in transition-all ${galleryShouldBlur ? 'blur-md brightness-50' : ''}`}
                  onClick={() => { if (galleryShouldBlur) { setMediaRevealed(true); return; } openGallery(i); }}
                />
              ) : isVid ? (
                <video
                  src={item.url}
                  className={`w-32 h-24 object-cover rounded-lg border border-border cursor-zoom-in bg-black transition-all ${galleryShouldBlur ? 'blur-md brightness-50' : ''}`}
                  muted
                  onClick={() => { if (galleryShouldBlur) { setMediaRevealed(true); return; } openGallery(i); }}
                />
              ) : (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm text-text-primary hover:bg-bg-hover"
                >
                  📎 {item.name ?? 'File'}
                </a>
              )}
            </div>
          );
        })}
        </div>
        {galleryShouldBlur && (
          <button
            type="button"
            onClick={() => setMediaRevealed(true)}
            className="absolute inset-0 flex flex-col items-center justify-center rounded-lg bg-black/45 text-white text-xs font-medium px-2 text-center"
          >
            <span>{galleryIsSpoilerOnly ? 'Spoiler - Click to reveal' : 'NSFW Media - Click to reveal'}</span>
            {!galleryIsSpoilerOnly && (
              <span className="mt-1 text-[11px] font-normal text-white/90">
                Subtags: [{galleryNsfwSubtagLabels.length > 0 ? galleryNsfwSubtagLabels.join(', ') : 'Tagged'}]
              </span>
            )}
          </button>
        )}
      </div>
    );
  }

  const url = resolveDmAttachmentUrl(authBase, message.attachmentUrl);
  if (!url) return null;

  const primaryThumbnailUrl = attachmentThumbnailUrl(message.attachments?.[0], enableImageThumbnailing, {
    mime: message.attachmentType, url: message.attachmentUrl,
  });
  const displayUrl = primaryThumbnailUrl
    ? (resolveDmAttachmentUrl(authBase, primaryThumbnailUrl) ?? url)
    : url;
  const mime = message.attachmentType || '';
  const name = message.attachmentName || 'Attachment';
  const size = formatDmAttachmentSize(message.attachmentSize);
  const shouldBlurAttachment = !mediaRevealed && shouldBlurAttachmentForNsfwTags(
    message.nsfwTags,
    { allowNsfw, nsfwLewds, nsfwBlood, nsfwGore }
  );
  const isSpoilerOnly = !mediaRevealed && !!(message.nsfwTags?.includes('spoiler')) && (message.nsfwTags?.length ?? 0) === 1;
  const nsfwSubtagLabels = getNsfwSubtagLabels(message.nsfwTags);

  const openMediaViewer = (playback?: MediaViewerPlayback) => {
    openModal('mediaViewer', {
      url,
      type: mime || null,
      name: message.attachmentName ?? null,
      author: senderUsername ?? null,
      avatarUrl: senderAvatarUrl ?? null,
      createdAt: message.createdAt ? Math.floor(message.createdAt / 1000) : null,
      size: message.attachmentSize ?? null,
      playback,
    });
  };

  if (mime.startsWith('image/')) {
    return (
      <div className="relative inline-block max-w-xl">
        <AutoSizingChatImage
          src={displayUrl}
          alt={name}
          maxWidth={576}
          maxHeight={384}
          placeholderWidth={320}
          placeholderHeight={180}
          className={`mt-2 rounded-lg border border-border bg-bg-input object-contain cursor-zoom-in transition-all ${
            shouldBlurAttachment ? 'blur-md brightness-50' : ''
          }`}
          onClick={() => {
            if (shouldBlurAttachment) {
              setMediaRevealed(true);
              return;
            }
            openMediaViewer();
          }}
        />
        {shouldBlurAttachment && (
          <button
            type="button"
            onClick={() => setMediaRevealed(true)}
            className="absolute inset-0 mt-2 flex flex-col items-center justify-center rounded-lg bg-black/45 text-white text-xs font-medium px-2 text-center"
          >
            <span>{isSpoilerOnly ? 'Spoiler - Click to reveal' : 'NSFW Media - Click to reveal'}</span>
            {!isSpoilerOnly && (
              <span className="mt-1 text-[11px] font-normal text-white/90">
                Subtags: [{nsfwSubtagLabels.length > 0 ? nsfwSubtagLabels.join(', ') : 'Tagged'}]
              </span>
            )}
          </button>
        )}
      </div>
    );
  }

  if (mime.startsWith('video/')) {
    return (
      <div className="relative inline-block max-w-xl">
        <InlineChatVideo
          src={url}
          wrapperClassName="mt-2"
          className={`max-w-xl max-h-96 rounded-lg border border-border bg-black transition-all ${
            shouldBlurAttachment ? 'blur-md brightness-50' : ''
          }`}
          onExpand={openMediaViewer}
          downloadName={message.attachmentName ?? null}
          hideControls={shouldBlurAttachment}
        />
        {shouldBlurAttachment && (
          <button
            type="button"
            onClick={() => setMediaRevealed(true)}
            className="absolute inset-0 mt-2 flex flex-col items-center justify-center rounded-lg bg-black/45 text-white text-xs font-medium px-2 text-center"
          >
            <span>{isSpoilerOnly ? 'Spoiler - Click to reveal' : 'NSFW Media - Click to reveal'}</span>
            {!isSpoilerOnly && (
              <span className="mt-1 text-[11px] font-normal text-white/90">
                Subtags: [{nsfwSubtagLabels.length > 0 ? nsfwSubtagLabels.join(', ') : 'Tagged'}]
              </span>
            )}
          </button>
        )}
      </div>
    );
  }

  if (mime.startsWith('audio/')) {
    const isExpired = typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt;
    if (isExpired) {
      return (
        <div className="mt-2 flex items-center gap-2 text-xs text-text-muted italic">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="opacity-50">
            <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.91-3c-.49 0-.9.36-.98.85C16.52 14.2 14.47 16 12 16s-4.52-1.8-4.93-4.15c-.08-.49-.49-.85-.98-.85-.61 0-1.09.54-1 1.14.49 3 2.89 5.35 5.91 5.78V20c0 .55.45 1 1 1s1-.45 1-1v-2.08c3.02-.43 5.42-2.78 5.91-5.78.1-.6-.39-1.14-1-1.14z" />
          </svg>
          Voice message expired
        </div>
      );
    }
    return (
      <div className="mt-2 inline-flex items-center gap-1.5">
        <AudioPlayer src={url} />
        {typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && (
          <ExpiryClockBadge expiresAt={message.voiceExpiresAt} />
        )}
      </div>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 inline-flex items-center gap-3 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm text-text-primary hover:bg-bg-hover"
    >
      <span>📎 {name}</span>
      {size ? <span className="text-text-muted">({size})</span> : null}
    </a>
  );
}

const MAX_AUTO_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AUTO_IMAGE_CIPHERTEXT_BYTES = MAX_AUTO_IMAGE_BYTES + 64 * 1024;

async function readBoundedBlob(response: Response, maxBytes: number): Promise<Blob> {
  const declaredLength = Number(response.headers.get('Content-Length'));
  if (declaredLength > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Encrypted attachment response is too large for automatic preview');
  }
  if (!response.body) throw new Error('Empty encrypted attachment response');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new Error('Encrypted attachment response is too large for automatic preview');
      parts.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new Blob(parts as BlobPart[]);
}

// Encrypted DM attachments bypass the HTTP cache. The ciphertext is decrypted
// into a fresh blob every time, so caching it saves nothing, and Chromium's
// cache stitched the ranged metadata probe and aborted auto-reads into short
// "complete" entries: every later read failed with ERR_CONTENT_LENGTH_MISMATCH
// ("Failed to fetch") at the same byte, while Central served the full file.
const ENCRYPTED_ATTACHMENT_FETCH: RequestInit = { cache: 'no-store' };

/** Return null if the signed endpoint cannot serve a bounded Range response. */
async function fetchMetadataPrefix(url: string, signal: AbortSignal): Promise<Blob | null> {
  const response = await fetch(url, {
    ...ENCRYPTED_ATTACHMENT_FETCH,
    headers: { Range: `bytes=0-${DM_ATTACHMENT_METADATA_PROBE_BYTES - 1}` }, signal,
  });
  if (response.status !== 206) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  return readBoundedBlob(response, DM_ATTACHMENT_METADATA_PROBE_BYTES);
}

const MAX_AUTO_ATTACHMENT_READS = 2;
let activeAutoAttachmentReads = 0;
const pendingAutoAttachmentReads: Array<() => void> = [];

function acquireAutoAttachmentRead(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
    const onAbort = () => {
      const index = pendingAutoAttachmentReads.indexOf(grant);
      if (index >= 0) pendingAutoAttachmentReads.splice(index, 1);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const grant = () => {
      if (signal.aborted) { onAbort(); return; }
      signal.removeEventListener('abort', onAbort);
      activeAutoAttachmentReads++;
      resolve(() => {
        activeAutoAttachmentReads--;
        pendingAutoAttachmentReads.shift()?.();
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (activeAutoAttachmentReads < MAX_AUTO_ATTACHMENT_READS) grant();
    else pendingAutoAttachmentReads.push(grant);
  });
}

function EncryptedAttachment({ attachment, message, authBase, senderUsername, senderAvatarUrl }: {
  attachment: MessageAttachment; message: DMMessage; authBase: string;
  senderUsername?: string | null; senderAvatarUrl?: string | null;
}) {
  const openModal = useUIStore((state) => state.openModal);
  const accountId = useAuthStore((state) => state.user?.id);
  const sessionToken = useAuthStore((state) => state.token);
  const allowNsfw = useContentSocialStore((state) => state.allowNsfw);
  const nsfwLewds = useContentSocialStore((state) => state.nsfwLewds);
  const nsfwBlood = useContentSocialStore((state) => state.nsfwBlood);
  const nsfwGore = useContentSocialStore((state) => state.nsfwGore);
  const [opened, setOpened] = useState<(DecryptedDmAttachment & { url: string; ownerId: string; ownerToken: string }) | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const openedRef = useRef<typeof opened>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const fetchControllerRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const autoAttemptRef = useRef<{ key: string; completed: boolean } | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; fetchControllerRef.current?.abort(); };
  }, []);
  useEffect(() => {
    const element = previewRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some((entry) => entry.isIntersecting));
    }, { threshold: 0.01 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => { if (opened) URL.revokeObjectURL(opened.url); }, [opened]);
  useEffect(() => () => { fetchControllerRef.current?.abort(); }, [accountId, sessionToken]);
  useEffect(() => {
    if (opened && (opened.ownerId !== accountId || opened.ownerToken !== sessionToken)) {
      fetchControllerRef.current?.abort();
      openedRef.current = null;
      setOpened(null);
    }
  }, [opened, accountId, sessionToken]);
  const shouldBlur = !revealed && shouldBlurAttachmentForNsfwTags(message.nsfwTags, { allowNsfw, nsfwLewds, nsfwBlood, nsfwGore });
  const expired = typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt;
  const openMediaViewer = (file: DecryptedDmAttachment & { ownerId: string; ownerToken: string }, playback?: MediaViewerPlayback) => {
    if (useAuthStore.getState().user?.id !== file.ownerId || useAuthStore.getState().token !== file.ownerToken) return;
    const viewerUrl = URL.createObjectURL(file.blob);
    openModal('mediaViewer', {
      url: viewerUrl, type: file.mime, name: file.name, size: file.size,
      author: senderUsername ?? null, avatarUrl: senderAvatarUrl ?? null,
      createdAt: message.createdAt ? Math.floor(message.createdAt / 1000) : null,
      playback,
      privateEncryptedMedia: { objectUrl: viewerUrl, ownerId: file.ownerId, ownerToken: file.ownerToken },
    });
  };
  const open = async (mode: 'manual' | 'auto' = 'manual', controller = new AbortController()) => {
    if (busyRef.current || (openedRef.current && openedRef.current.ownerId === accountId && openedRef.current.ownerToken === sessionToken)) return;
    busyRef.current = true;
    fetchControllerRef.current = controller;
    setOpening(true);
    setError(null);
    try {
      const ownerId = accountId;
      const ownerToken = sessionToken;
      if (!ownerId || !ownerToken) throw new Error('Sign in to open this attachment');
      const isCurrent = () => mountedRef.current && !controller.signal.aborted && useAuthStore.getState().user?.id === ownerId && useAuthStore.getState().token === ownerToken;
      if (!attachment.attachmentId || !Number.isInteger(attachment.keyVersion)) throw new Error('Encrypted attachment metadata is missing');
      const secret = await loadConversationSecretForCurrentDevice(message.conversationId, attachment.keyVersion!);
      if (!secret) throw new Error('This device does not have the DM key for this attachment');
      const signedUrl = resolveDmAttachmentUrl(authBase, attachment.url);
      if (!signedUrl) throw new Error('Encrypted attachment URL is missing');
      const parsedUrl = new URL(signedUrl);
      if (parsedUrl.origin !== new URL(authBase).origin || !parsedUrl.pathname.startsWith('/uploads/dms/')) throw new Error('Invalid Central attachment URL');
      if (!isCurrent()) throw new Error('Account changed while opening attachment');
      const response = await fetch(signedUrl, { ...ENCRYPTED_ATTACHMENT_FETCH, signal: controller.signal });
      if (!response.ok) throw new Error(`Attachment download failed (HTTP ${response.status})`);
      const encrypted = mode === 'auto'
        ? await readBoundedBlob(response, MAX_AUTO_IMAGE_CIPHERTEXT_BYTES)
        : await response.blob();
      if (!isCurrent()) throw new Error('Account changed while opening attachment');
      const plaintext = await decryptDmAttachment(encrypted, secret, message.conversationId, attachment.attachmentId, attachment.keyVersion!);
      if (!isCurrent()) throw new Error('Account changed while opening attachment');
      const openedFile = { ...plaintext, url: URL.createObjectURL(plaintext.blob), ownerId, ownerToken };
      openedRef.current = openedFile;
      setOpened(openedFile);
      if (mode === 'manual' && !shouldBlur && (plaintext.mime.startsWith('image/') || plaintext.mime.startsWith('video/'))) {
        openMediaViewer({ ...plaintext, ownerId, ownerToken });
      }
    } catch (caught) {
      if (mountedRef.current && !controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'Could not decrypt this attachment');
    } finally {
      if (fetchControllerRef.current === controller) fetchControllerRef.current = null;
      busyRef.current = false;
      if (mountedRef.current) setOpening(false);
    }
  };
  useEffect(() => {
    if (!visible || shouldBlur || expired || !accountId || !sessionToken || openedRef.current) return;
    const attemptKey = `${accountId}:${sessionToken}:${message.conversationId}:${attachment.attachmentId}:${attachment.keyVersion}:${attachment.url}`;
    if (autoAttemptRef.current?.key === attemptKey) return;
    autoAttemptRef.current = { key: attemptKey, completed: false };
    const controller = new AbortController();
    void (async () => {
      const release = await acquireAutoAttachmentRead(controller.signal);
      try {
        if (!attachment.attachmentId || !Number.isInteger(attachment.keyVersion)) return;
        const secret = await loadConversationSecretForCurrentDevice(message.conversationId, attachment.keyVersion!);
        if (!secret || controller.signal.aborted) return;
        const signedUrl = resolveDmAttachmentUrl(authBase, attachment.url);
        if (!signedUrl) return;
        const parsedUrl = new URL(signedUrl);
        if (parsedUrl.origin !== new URL(authBase).origin || !parsedUrl.pathname.startsWith('/uploads/dms/')) return;
        const prefix = await fetchMetadataPrefix(signedUrl, controller.signal);
        if (!prefix || controller.signal.aborted) return;
        const metadata = await decryptDmAttachmentMetadataPrefix(prefix, secret, message.conversationId, attachment.attachmentId, attachment.keyVersion!);
        if (metadata.mime.startsWith('image/') && metadata.size <= MAX_AUTO_IMAGE_BYTES && !controller.signal.aborted) await open('auto', controller);
      } catch {
        // Unsupported Range responses or failed metadata stay available through the explicit button.
      } finally {
        if (!controller.signal.aborted && autoAttemptRef.current?.key === attemptKey) autoAttemptRef.current.completed = true;
        release();
      }
    })().catch(() => {});
    return () => {
      controller.abort();
      if (autoAttemptRef.current?.key === attemptKey && !autoAttemptRef.current.completed) autoAttemptRef.current = null;
    };
  // Probe once when the attachment enters the viewport or its content cover is revealed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, shouldBlur, expired, accountId, sessionToken, attachment.attachmentId, attachment.keyVersion, attachment.url, authBase, message.conversationId]);
  return (
    <div ref={previewRef} className="mt-2 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm text-text-primary">
      <div>🔒 End-to-end encrypted attachment</div>
      {expired ? <div className="mt-1 text-text-muted">Voice message expired</div> : !opened || opened.ownerId !== accountId || opened.ownerToken !== sessionToken ? <button type="button" disabled={opening} onClick={() => { void open(); }} className="mt-1 text-accent hover:underline disabled:opacity-60">{opening ? 'Decrypting…' : 'Decrypt and open'}</button> : (
        <div className="mt-2 flex flex-col gap-2">
          {shouldBlur ? <button type="button" onClick={() => setRevealed(true)} className="rounded-lg border border-border bg-black/45 px-3 py-2 text-white">Spoiler or NSFW media — click to reveal</button> : <>
            {opened.mime.startsWith('image/') && <AutoSizingChatImage src={opened.url} alt={opened.name} maxWidth={576} maxHeight={384} placeholderWidth={320} placeholderHeight={180} className="max-w-xl max-h-96 rounded-lg object-contain cursor-zoom-in" onClick={() => openMediaViewer(opened)} />}
            {opened.mime.startsWith('video/') && <InlineChatVideo src={opened.url} className="max-w-xl max-h-96 rounded-lg" onExpand={(playback) => openMediaViewer(opened, playback)} downloadName={opened.name} />}
            {opened.mime.startsWith('audio/') && <audio src={opened.url} controls />}
            <a href={opened.url} download={opened.name} className="text-accent hover:underline">Download {opened.name}</a>
          </>}
        </div>
      )}
      {error && <div role="alert" className="mt-1 text-red-400">{error}</div>}
    </div>
  );
}

export function DMAttachmentPreview(props: DMAttachmentPreviewProps) {
  const attachments = props.message.attachments;
  if (attachments?.some((attachment) => attachment.encrypted)) {
    return <div className="flex flex-wrap gap-2">{attachments.map((attachment, index) => attachment.encrypted
      ? <EncryptedAttachment key={attachment.attachmentId ?? index} attachment={attachment} message={props.message} authBase={props.authBase} senderUsername={props.senderUsername} senderAvatarUrl={props.senderAvatarUrl} />
      : <div key={index}><span className="text-xs text-text-muted">Server-readable legacy attachment</span><LegacyDMAttachmentPreview {...props} message={{ ...props.message, attachments: [attachment], attachmentUrl: attachment.url, attachmentName: attachment.name, attachmentType: attachment.type ?? attachment.mime, attachmentSize: attachment.size }} /></div>)}</div>;
  }
  if (!attachments?.length && !props.message.attachmentUrl) return null;
  return <div><div className="text-xs text-text-muted">Server-readable legacy attachment</div><LegacyDMAttachmentPreview {...props} /></div>;
}
