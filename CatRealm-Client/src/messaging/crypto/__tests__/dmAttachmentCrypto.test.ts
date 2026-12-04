import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { createDecipheriv, hkdfSync, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptDmAttachment, encryptDmAttachment } from '../dmAttachmentCrypto';

const conversationId = 'conversation-1';
const keyVersion = 7;
const secret = new Uint8Array(32).fill(23);
const secretBase64 = Buffer.from(secret).toString('base64');

function decryptNodeRecord(ciphertext: Buffer, offset: number, key: Buffer, attachmentId: string, index: number, kind: 'meta' | 'data') {
  const nonce = ciphertext.subarray(offset, offset + 12);
  const length = ciphertext.readUInt32BE(offset + 12);
  const sealed = ciphertext.subarray(offset + 16, offset + 16 + length);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(`catrealm:dm-attachment:v1:${conversationId}:${attachmentId}:${keyVersion}:${index}:${kind}`));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return { plaintext: Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]), next: offset + 16 + length };
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('File', NodeFile);
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(() => vi.unstubAllGlobals());

describe('V2 DM attachment format', () => {
  it('round trips empty and multi-chunk files and authenticates the metadata', async () => {
    for (const size of [0, 300_001]) {
      const content = Uint8Array.from({ length: size }, (_, index) => index % 251);
      const source = new NodeFile([content], 'photo.png', { type: 'image/png' }) as unknown as File;
      const encrypted = await encryptDmAttachment(source, secretBase64, conversationId, keyVersion);
      expect(encrypted.file.name).toBe(`${encrypted.attachmentId}.crdme`);
      expect(encrypted.file.type).toBe('application/octet-stream');
      expect(await encrypted.file.text()).not.toContain('photo.png');
      const decrypted = await decryptDmAttachment(encrypted.file, secretBase64, conversationId, encrypted.attachmentId, keyVersion);
      expect(decrypted.name).toBe('photo.png');
      expect(decrypted.mime).toBe('image/png');
      expect(Buffer.from(await decrypted.blob.arrayBuffer())).toEqual(Buffer.from(content));

      // Independent Node AES-GCM reader checks the published byte contract.
      const bytes = Buffer.from(await encrypted.file.arrayBuffer());
      expect(bytes.subarray(0, 8).toString()).toBe('CRDMF001');
      expect(bytes.readUInt32BE(24)).toBe(keyVersion);
      const key = Buffer.from(hkdfSync('sha256', secret, Buffer.from(conversationId), Buffer.from(`catrealm:dm-attachment:v1:${encrypted.attachmentId}`), 32));
      let offset = 28;
      const metadata = decryptNodeRecord(bytes, offset, key, encrypted.attachmentId, 0, 'meta');
      expect(JSON.parse(metadata.plaintext.toString())).toEqual({ name: 'photo.png', mime: 'image/png', size, chunks: Math.ceil(size / (256 * 1024)) });
      offset = metadata.next;
      const parts: Buffer[] = [];
      for (let i = 0; i < Math.ceil(size / (256 * 1024)); i++) {
        const record = decryptNodeRecord(bytes, offset, key, encrypted.attachmentId, i + 1, 'data');
        parts.push(record.plaintext);
        offset = record.next;
      }
      expect(offset).toBe(bytes.length);
      expect(Buffer.concat(parts)).toEqual(Buffer.from(content));
    }
  });

  it('rejects tampering, truncation, and wrong conversation or key metadata', async () => {
    const source = new NodeFile([new Uint8Array(300_001).fill(7)], 'doc.pdf', { type: 'application/pdf' }) as unknown as File;
    const encrypted = await encryptDmAttachment(source, secretBase64, conversationId, keyVersion);
    const bytes = new Uint8Array(await encrypted.file.arrayBuffer());
    const tampered = bytes.slice();
    tampered[tampered.length - 20] ^= 1;
    await expect(decryptDmAttachment(new NodeBlob([tampered]) as Blob, secretBase64, conversationId, encrypted.attachmentId, keyVersion)).rejects.toThrow();
    await expect(decryptDmAttachment(new NodeBlob([bytes.slice(0, -1)]) as Blob, secretBase64, conversationId, encrypted.attachmentId, keyVersion)).rejects.toThrow();
    await expect(decryptDmAttachment(encrypted.file, secretBase64, 'another-conversation', encrypted.attachmentId, keyVersion)).rejects.toThrow();
    await expect(decryptDmAttachment(encrypted.file, secretBase64, conversationId, '0'.repeat(32), keyVersion)).rejects.toThrow();
    await expect(decryptDmAttachment(encrypted.file, secretBase64, conversationId, encrypted.attachmentId, keyVersion + 1)).rejects.toThrow();
  });
});
