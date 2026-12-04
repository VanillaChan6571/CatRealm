import type { MessageAttachment } from '@/types';
import { File, Paths } from 'expo-file-system';
import { getRandomBytes } from 'expo-crypto';
import { AUTH_BASE, authApi } from '@/lib/api';
import { appendFormDataFile } from '@/lib/formData';
import { decryptDmAttachment } from '@/lib/dmAttachmentCrypto';
import { loadConversationSecretForCurrentDevice } from '@/lib/dmKeyStore';
import { captureAccountSession } from '@/lib/accountSession';

export type ReportableSafetyArtifact = {
  key: string;
  kind: 'image' | 'link';
  label: string;
  evidence: Record<string, unknown>;
  encryptedAttachment?: { url: string; attachmentId: string; keyVersion: number };
};

export type EncryptedDmAttachmentReport = {
  scopeKind: 'dm';
  scopeId: string;
  messageId: string;
  artifactKind: 'image';
  artifactKey: string;
  reason: string;
  details: string;
  evidence: Record<string, unknown>;
};

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

function normalizedUrl(value: string): string | null {
  const candidate = value.replace(/[),.!?\]}]+$/g, '');
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return null;
  }
}

export function reportableSafetyArtifacts(
  messageText: string,
  attachments: MessageAttachment[] | null | undefined,
): ReportableSafetyArtifact[] {
  const artifacts: ReportableSafetyArtifact[] = [];
  (attachments ?? []).forEach((attachment, index) => {
    if (attachment.encrypted === true) {
      const { attachmentId, keyVersion, url } = attachment;
      if (typeof attachmentId !== 'string' || !/^[0-9a-f]{32}$/.test(attachmentId)
        || typeof keyVersion !== 'number' || !Number.isSafeInteger(keyVersion) || keyVersion < 1
        || typeof url !== 'string' || !url) return;
      artifacts.push({
        key: `attachment:${index}`,
        kind: 'image',
        label: `Encrypted attachment ${index + 1}`,
        evidence: {
          attachmentIndex: index,
          attachmentUrl: url.split('?')[0],
          attachmentType: 'application/octet-stream',
          attachmentName: null,
        },
        encryptedAttachment: { url, attachmentId, keyVersion },
      });
      return;
    }
    const mime = attachment.mime ?? attachment.type ?? '';
    if (!mime.startsWith('image/')) return;
    artifacts.push({
      key: `attachment:${index}`,
      kind: 'image',
      label: attachment.name ? `Image: ${attachment.name}` : `Image ${index + 1}`,
      evidence: {
        attachmentIndex: index,
        attachmentUrl: typeof attachment.url === 'string' ? attachment.url.split('?')[0] : null,
        attachmentType: mime,
        attachmentName: attachment.name ?? null,
      },
    });
  });
  const seen = new Set<string>();
  for (const raw of String(messageText || '').match(URL_RE) ?? []) {
    const url = normalizedUrl(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    artifacts.push({
      key: `link:${url}`.slice(0, 512),
      kind: 'link',
      label: url,
      evidence: { selectedUrl: url },
    });
  }
  return artifacts;
}

/** The reporter explicitly discloses one decrypted DM image to Central. */
export async function submitEncryptedDmAttachmentReport(
  artifact: ReportableSafetyArtifact,
  report: EncryptedDmAttachmentReport,
): Promise<void> {
  const selected = artifact.encryptedAttachment;
  if (!selected || artifact.kind !== 'image' || report.scopeKind !== 'dm'
    || report.artifactKey !== artifact.key || !/^attachment:\d+$/.test(artifact.key)) {
    throw new Error('Select an encrypted DM attachment to report.');
  }

  const signedUrl = new URL(selected.url, AUTH_BASE);
  if (signedUrl.origin !== new URL(AUTH_BASE).origin || !signedUrl.pathname.startsWith('/uploads/dms/')) {
    throw new Error('This attachment has an invalid Central download URL.');
  }
  const session = captureAccountSession();
  if (session.user?.accountType !== 'central') {
    throw new Error('Encrypted DM attachment reports require a Central account.');
  }
  const assertCurrent = () => {
    if (!session.isCurrent()) throw new Error('Account changed during safety report. Try again.');
  };
  const secret = await loadConversationSecretForCurrentDevice(report.scopeId, selected.keyVersion, true);
  assertCurrent();
  if (!secret) throw new Error('This device cannot open the selected attachment. Recover its DM key first.');

  const random = Array.from(getRandomBytes(8), byte => byte.toString(16).padStart(2, '0')).join('');
  const destination = new File(Paths.cache, `dm-report-${selected.attachmentId}-${random}.crdme`);
  let downloaded: File | null = null;
  let plaintext: File | null = null;
  try {
    downloaded = await File.downloadFileAsync(signedUrl.toString(), destination);
    assertCurrent();
    const opened = await decryptDmAttachment(
      downloaded, secret, report.scopeId, selected.attachmentId, selected.keyVersion,
    );
    plaintext = opened.file;
    assertCurrent();
    if (!opened.mime.startsWith('image/')) {
      throw new Error('This encrypted attachment is not an image and cannot use the image report form.');
    }
    const form = new FormData();
    form.append('report', JSON.stringify({
      ...report,
      attachmentId: selected.attachmentId,
      keyVersion: selected.keyVersion,
      evidence: {
        ...report.evidence,
        attachmentType: opened.mime,
        attachmentName: opened.name,
        attachmentSize: opened.size,
      },
    }));
    appendFormDataFile(form, 'evidenceFile', {
      uri: plaintext.uri,
      name: plaintext.name,
      type: opened.mime,
    });
    assertCurrent();
    const preflight = {
      scopeId: report.scopeId,
      messageId: report.messageId,
      artifactKey: report.artifactKey,
      attachmentId: selected.attachmentId,
      keyVersion: selected.keyVersion,
    };
    await authApi.post('/api/safety/reports/encrypted-attachment', form, {
      headers: {
        'Content-Type': 'multipart/form-data',
        'X-CatRealm-Report-Target': JSON.stringify(preflight),
      },
    });
    assertCurrent();
  } finally {
    try { plaintext?.delete(); } catch { /* Cleanup must not mask the report result. */ }
    try { downloaded?.delete(); } catch { /* Cleanup must not mask the report result. */ }
    try { destination.delete(); } catch { /* Cleanup must not mask the report result. */ }
  }
}

export function hideReportedLinks(messageText: string, hiddenKeys: ReadonlySet<string>): string {
  return String(messageText || '').replace(URL_RE, (raw) => {
    const url = normalizedUrl(raw);
    return url && hiddenKeys.has(`link:${url}`.slice(0, 512))
      ? '[Hidden—reported for safety]'
      : raw;
  });
}

export function hideReportedAttachments(
  attachments: MessageAttachment[] | null | undefined,
  hiddenKeys: ReadonlySet<string>,
): MessageAttachment[] | null {
  if (!attachments?.length) return null;
  const visible = attachments.filter((_attachment, index) => !hiddenKeys.has(`attachment:${index}`));
  return visible.length ? visible : null;
}

export function safetyHiddenArtifactKeys(
  artifacts: ReadonlyArray<{ artifactKey: string; state: string; hiddenForUser: boolean }> | null | undefined,
): string[] {
  return (artifacts ?? [])
    .filter((artifact) => artifact.hiddenForUser || artifact.state === 'quarantined' || artifact.state === 'removed')
    .map((artifact) => artifact.artifactKey);
}
