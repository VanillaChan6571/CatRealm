import { useEffect, useRef, useState } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { getRandomBytes } from 'expo-crypto';
import type { DMMessage, MessageAttachment } from '@/types';
import { Text, Pressable } from '@/components';
import { useTheme } from '@/theme';
import { AUTH_BASE } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { loadConversationSecretForCurrentDevice } from '@/lib/dmKeyStore';
import { decryptDmAttachment } from '@/lib/dmAttachmentCrypto';
import { captureAccountSession } from '@/lib/accountSession';

type OpenedAttachment = { file: File; name: string; mime: string; isCurrent: () => boolean };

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

function EncryptedFileCard({ message, attachment }: { message: DMMessage; attachment: MessageAttachment }) {
  const theme = useTheme();
  const accountId = useAuthStore((state) => state.user?.id);
  const accountToken = useAuthStore((state) => state.token);
  const accountSyncKey = useAuthStore((state) => state.syncKey);
  const [opened, setOpened] = useState<OpenedAttachment | null>(null);
  const openedRef = useRef<OpenedAttachment | null>(null);
  const mountedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expired = typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt;
  const currentOpened = opened?.isCurrent() ? opened : null;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const file = openedRef.current?.file;
      openedRef.current = null;
      try { file?.delete(); } catch { /* Cache cleanup is best effort. */ }
    };
  }, []);
  useEffect(() => {
    if (opened && !opened.isCurrent()) {
      if (openedRef.current?.file === opened.file) openedRef.current = null;
      try { opened.file.delete(); } catch { /* Cache cleanup is best effort. */ }
      setOpened(null);
    }
  }, [accountId, accountToken, accountSyncKey, opened]);

  const decryptAndOpen = async () => {
    if (busy || (typeof message.voiceExpiresAt === 'number' && message.voiceExpiresAt > 0 && Date.now() > message.voiceExpiresAt)) return;
    if (currentOpened) {
      try { await currentOpened.file.preview({ title: currentOpened.name, mimeType: currentOpened.mime }); }
      catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not open attachment'); }
      return;
    }
    if (opened) {
      if (openedRef.current?.file === opened.file) openedRef.current = null;
      try { opened.file.delete(); } catch { /* Cache cleanup is best effort. */ }
      setOpened(null);
    }
    setBusy(true);
    setError(null);
    let downloaded: File | null = null;
    let destination: File | null = null;
    try {
      if (!attachment.attachmentId || !Number.isInteger(attachment.keyVersion) || !attachment.url) {
        throw new Error('Encrypted attachment metadata is missing');
      }
      const session = captureAccountSession();
      if (!session.user?.id) throw new Error('Sign in to open this attachment');
      const assertCurrent = () => {
        if (!mountedRef.current || !session.isCurrent()) throw new Error('Account or view changed while opening attachment');
      };
      const secret = await loadConversationSecretForCurrentDevice(message.conversationId, attachment.keyVersion!);
      assertCurrent();
      if (!secret) throw new Error('This device does not have this DM key');
      destination = new File(Paths.cache, `${attachment.attachmentId}-${randomSuffix()}.crdme`);
      downloaded = await File.downloadFileAsync(signedUrl(attachment.url), destination);
      assertCurrent();
      const plaintext = await decryptDmAttachment(downloaded, secret, message.conversationId, attachment.attachmentId, attachment.keyVersion!);
      if (!mountedRef.current || !session.isCurrent()) {
        try { plaintext.file.delete(); } catch { /* Cache cleanup is best effort. */ }
        throw new Error('Account or view changed while opening attachment');
      }
      const next = { file: plaintext.file, name: plaintext.name, mime: plaintext.mime, isCurrent: session.isCurrent };
      openedRef.current = next;
      setOpened(next);
      const canPreview = await plaintext.file.canPreview({ mimeType: plaintext.mime });
      if (canPreview && mountedRef.current && session.isCurrent() && openedRef.current?.file === plaintext.file) {
        await plaintext.file.preview({ title: plaintext.name, mimeType: plaintext.mime });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not open encrypted attachment');
    } finally {
      try { downloaded?.delete(); } catch { /* Ciphertext cleanup is best effort. */ }
      try { destination?.delete(); } catch { /* Partial downloads also need cleanup. */ }
      setBusy(false);
    }
  };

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
    <View style={{ marginTop: 8, borderWidth: 1, borderColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev2, borderRadius: 10, padding: 10 }}>
      <Text variant="caption" color={theme.colors.text}>🔒 End-to-end encrypted attachment</Text>
      {expired ? <Text variant="caption" color={theme.colors.text3} style={{ marginTop: 6 }}>Voice message expired</Text> : <>
        <Pressable onPress={decryptAndOpen} disabled={busy} style={{ marginTop: 6 }}>
          {busy ? <ActivityIndicator size="small" /> : <Text variant="caption" color={theme.colors.accent}>{currentOpened ? `Open ${currentOpened.name}` : message.nsfwTags?.length ? 'Decrypt and reveal sensitive attachment' : 'Decrypt and open'}</Text>}
        </Pressable>
        {currentOpened && <Pressable onPress={share} style={{ marginTop: 6 }}><Text variant="caption" color={theme.colors.accent}>Share decrypted copy</Text></Pressable>}
      </>}
      {error && <Text variant="caption" color={theme.colors.danger} style={{ marginTop: 6 }}>{error}</Text>}
    </View>
  );
}

export function SecureDMAttachments({ message }: { message: DMMessage }) {
  const attachments = message.attachments?.filter((attachment) => attachment.encrypted) ?? [];
  if (!attachments.length) return null;
  return <View>{attachments.map((attachment, index) => <EncryptedFileCard key={attachment.attachmentId ?? index} message={message} attachment={attachment} />)}</View>;
}
