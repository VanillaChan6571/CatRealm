const mockFiles = new Map<string, Uint8Array>();

jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    constructor(...parts: string[]) { this.uri = parts.join('/'); }
    get name() { return this.uri.split('/').pop() || ''; }
    create() { mockFiles.set(this.uri, new Uint8Array()); }
    delete() { mockFiles.delete(this.uri); }
    open(_mode: string) {
      const uri = this.uri;
      let offset = 0;
      return {
        get size() { return mockFiles.get(uri)?.length ?? null; },
        async readBytes(count: number) {
          const source = mockFiles.get(uri) ?? new Uint8Array();
          const chunk = source.slice(offset, offset + count);
          offset += chunk.length;
          return chunk;
        },
        async writeBytes(bytes: Uint8Array) {
          const old = mockFiles.get(uri) ?? new Uint8Array();
          const next = new Uint8Array(Math.max(old.length, offset + bytes.length));
          next.set(old);
          next.set(bytes, offset);
          mockFiles.set(uri, next);
          offset += bytes.length;
        },
        close() {},
      };
    }
  }
  return { File: MockFile, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths: { cache: 'cache:' } };
});

jest.mock('expo-crypto', () => {
  let counter = 0;
  return { getRandomBytes: (length: number) => new Uint8Array(length).fill(++counter & 255) };
});

import { File } from 'expo-file-system';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { encryptDmAttachment, decryptDmAttachment, decryptDmAttachmentManifest, DM_ATTACHMENT_METADATA_PROBE_BYTES } from '../dmAttachmentCrypto';

const secretBase64 = Buffer.alloc(32, 23).toString('base64');

beforeEach(() => mockFiles.clear());

test('mobile chunked crypto authenticates the file, context, and complete length', async () => {
  const source = new File('mem:source');
  const bytes = Uint8Array.from({ length: 300_001 }, (_, index) => index % 251);
  mockFiles.set(source.uri, bytes);
  const encrypted = await encryptDmAttachment({ uri: source.uri, name: 'photo.png', mime: 'image/png' }, secretBase64, 'conversation-1', 7);
  const ciphertext = mockFiles.get(encrypted.file.uri)!;
  expect(Buffer.from(ciphertext.subarray(0, 8)).toString()).toBe('CRDMF001');
  expect(Buffer.from(ciphertext).includes(Buffer.from('photo.png'))).toBe(false);
  // Independently decode the mobile output with Node AES-GCM to check the
  // shared desktop/mobile wire format, including HKDF info and record AAD.
  const wire = Buffer.from(ciphertext);
  const key = Buffer.from(hkdfSync('sha256', Buffer.alloc(32, 23), Buffer.from('conversation-1'), Buffer.from(`catrealm:dm-attachment:v1:${encrypted.attachmentId}`), 32));
  const metadataLength = wire.readUInt32BE(40);
  const sealedMetadata = wire.subarray(44, 44 + metadataLength);
  const decipher = createDecipheriv('aes-256-gcm', key, wire.subarray(28, 40));
  decipher.setAAD(Buffer.from(`catrealm:dm-attachment:v1:conversation-1:${encrypted.attachmentId}:7:0:meta`));
  decipher.setAuthTag(sealedMetadata.subarray(-16));
  const metadata = JSON.parse(Buffer.concat([decipher.update(sealedMetadata.subarray(0, -16)), decipher.final()]).toString());
  expect(metadata).toEqual({ name: 'photo.png', mime: 'image/png', size: bytes.length, chunks: 2 });
  const prefix = ciphertext.slice(0, DM_ATTACHMENT_METADATA_PROBE_BYTES);
  expect(decryptDmAttachmentManifest(prefix, secretBase64, 'conversation-1', encrypted.attachmentId, 7)).toEqual(metadata);
  await expect(() => decryptDmAttachmentManifest(prefix, secretBase64, 'wrong-conversation', encrypted.attachmentId, 7)).toThrow();
  const tamperedManifest = prefix.slice();
  tamperedManifest[45] ^= 1;
  expect(() => decryptDmAttachmentManifest(tamperedManifest, secretBase64, 'conversation-1', encrypted.attachmentId, 7)).toThrow();
  const plaintext = await decryptDmAttachment(encrypted.file, secretBase64, 'conversation-1', encrypted.attachmentId, 7);
  expect(plaintext.name).toBe('photo.png');
  expect(plaintext.mime).toBe('image/png');
  expect(Buffer.from(mockFiles.get(plaintext.file.uri)!)).toEqual(Buffer.from(bytes));
  await expect(decryptDmAttachment(encrypted.file, secretBase64, 'wrong-conversation', encrypted.attachmentId, 7)).rejects.toThrow();
  await expect(decryptDmAttachment(encrypted.file, secretBase64, 'conversation-1', '0'.repeat(32), 7)).rejects.toThrow();
  await expect(decryptDmAttachment(encrypted.file, secretBase64, 'conversation-1', encrypted.attachmentId, 8)).rejects.toThrow();
  const tampered = ciphertext.slice();
  tampered[tampered.length - 20] ^= 1;
  mockFiles.set(encrypted.file.uri, tampered);
  await expect(decryptDmAttachment(encrypted.file, secretBase64, 'conversation-1', encrypted.attachmentId, 7)).rejects.toThrow();
  mockFiles.set(encrypted.file.uri, ciphertext.slice(0, -1));
  await expect(decryptDmAttachment(encrypted.file, secretBase64, 'conversation-1', encrypted.attachmentId, 7)).rejects.toThrow();
});
