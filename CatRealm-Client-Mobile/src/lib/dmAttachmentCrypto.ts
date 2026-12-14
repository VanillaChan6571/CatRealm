import { File, FileMode, Paths } from 'expo-file-system';
import { AES } from '@stablelib/aes';
import { GCM } from '@stablelib/gcm';
import { hmac } from '@stablelib/hmac';
import { SHA256 } from '@stablelib/sha256';
import { getRandomBytes } from 'expo-crypto';
import { base64ToBytes, bytesToUtf8, utf8ToBytes } from '@/utils/dmCrypto';

const MAGIC = utf8ToBytes('CRDMF001');
const CHUNK_BYTES = 256 * 1024;
const MAX_PLAINTEXT_BYTES = 50 * 1024 * 1024;
const MAX_METADATA_BYTES = 4096;
const HEADER_BYTES = 28;
// Header, record header, and the largest permitted authenticated metadata record.
export const DM_ATTACHMENT_METADATA_PROBE_BYTES = HEADER_BYTES + 16 + MAX_METADATA_BYTES + 16;

// A crash can leave plaintext previews in the OS cache. Remove leftovers when
// this module first loads; active previews are separately removed on unmount.
try {
  for (const entry of Paths.cache.list()) {
    if (entry instanceof File && /^dm-open-[0-9a-f]{32}-[0-9a-f]{16}\./.test(entry.name)) {
      try { entry.delete(); } catch { /* Cache cleanup is best effort. */ }
    }
  }
} catch { /* Cache listing may be unavailable on this device. */ }

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromHex(value: string): Uint8Array {
  if (!/^[0-9a-f]{32}$/.test(value)) throw new Error('Invalid attachment ID');
  return Uint8Array.from(value.match(/../g)!, (part) => Number.parseInt(part, 16));
}

function u32(value: number): Uint8Array {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, value, false);
  return output;
}

function readU32(value: Uint8Array, offset: number): number {
  return new DataView(value.buffer, value.byteOffset + offset, 4).getUint32(0, false);
}

function join(...parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return output;
}

function cleanName(value: string): string {
  return Array.from(value, (char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    return char === '/' || char === '\\' || codePoint < 32 || codePoint === 127 ? '_' : char;
  }).join('').slice(0, 255) || 'Attachment';
}

function aad(conversationId: string, attachmentId: string, keyVersion: number, recordIndex: number, kind: 'meta' | 'data'): Uint8Array {
  return utf8ToBytes(`catrealm:dm-attachment:v1:${conversationId}:${attachmentId}:${keyVersion}:${recordIndex}:${kind}`);
}

function fileKey(secretBase64: string, conversationId: string, attachmentId: string): Uint8Array {
  const secret = base64ToBytes(secretBase64);
  if (secret.length !== 32) throw new Error('Invalid DM conversation key');
  const prk = hmac(SHA256, utf8ToBytes(conversationId), secret);
  return hmac(SHA256, prk, join(utf8ToBytes(`catrealm:dm-attachment:v1:${attachmentId}`), new Uint8Array([1])));
}

type AttachmentManifest = { name: string; mime: string; size: number; chunks: number };

function parseManifest(metadataBytes: Uint8Array): AttachmentManifest {
  let metadata: { name?: unknown; mime?: unknown; size?: unknown; chunks?: unknown };
  try { metadata = JSON.parse(bytesToUtf8(metadataBytes)); }
  catch { throw new Error('Invalid encrypted attachment metadata'); }
  if (typeof metadata.name !== 'string' || typeof metadata.mime !== 'string'
    || !Number.isInteger(metadata.size) || (metadata.size as number) < 0 || (metadata.size as number) > MAX_PLAINTEXT_BYTES
    || metadata.chunks !== Math.ceil((metadata.size as number) / CHUNK_BYTES)) throw new Error('Invalid encrypted attachment manifest');
  const mime = /^(image\/(?:jpeg|png|webp|gif|avif)|video\/(?:mp4|webm)|audio\/[a-z0-9.+-]+|application\/(?:pdf|zip|json)|text\/(?:plain|markdown|csv))$/i.test(metadata.mime)
    ? metadata.mime : 'application/octet-stream';
  return { name: cleanName(metadata.name), mime, size: metadata.size as number, chunks: metadata.chunks as number };
}

/** Authenticates the small encrypted manifest without downloading file contents. */
export function decryptDmAttachmentManifest(
  prefix: Uint8Array, secretBase64: string, conversationId: string, attachmentId: string, keyVersion: number,
): AttachmentManifest {
  fromHex(attachmentId);
  if (prefix.length < HEADER_BYTES + 32 || prefix.length > DM_ATTACHMENT_METADATA_PROBE_BYTES) {
    throw new Error('Invalid encrypted attachment metadata size');
  }
  if (hex(prefix.subarray(0, 8)) !== hex(MAGIC) || hex(prefix.subarray(8, 24)) !== attachmentId || readU32(prefix, 24) !== keyVersion) {
    throw new Error('Encrypted attachment belongs to a different file or key');
  }
  const length = readU32(prefix, HEADER_BYTES + 12);
  if (length < 16 || length > MAX_METADATA_BYTES + 16 || HEADER_BYTES + 16 + length > prefix.length) {
    throw new Error('Invalid encrypted attachment record');
  }
  const cipher = new AES(fileKey(secretBase64, conversationId, attachmentId));
  const gcm = new GCM(cipher);
  try {
    const nonce = prefix.subarray(HEADER_BYTES, HEADER_BYTES + 12);
    const sealed = prefix.subarray(HEADER_BYTES + 16, HEADER_BYTES + 16 + length);
    const opened = gcm.open(nonce, sealed, aad(conversationId, attachmentId, keyVersion, 0, 'meta'));
    if (!opened) throw new Error('Encrypted attachment authentication failed');
    return parseManifest(opened);
  } finally {
    gcm.clean();
    cipher.clean();
  }
}

async function readExact(handle: ReturnType<File['open']>, count: number): Promise<Uint8Array> {
  const output = new Uint8Array(count);
  let offset = 0;
  while (offset < count) {
    const chunk = await handle.readBytes(count - offset);
    if (!chunk.length) throw new Error('Truncated encrypted attachment');
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

async function writeRecord(handle: ReturnType<File['open']>, nonce: Uint8Array, sealed: Uint8Array): Promise<void> {
  await handle.writeBytes(nonce);
  await handle.writeBytes(u32(sealed.length));
  await handle.writeBytes(sealed);
}

export async function encryptDmAttachment(
  source: { uri: string; name: string; mime: string }, secretBase64: string, conversationId: string, keyVersion: number,
): Promise<{ file: File; attachmentId: string }> {
  if (!Number.isInteger(keyVersion) || keyVersion < 1 || keyVersion > 0xffffffff) throw new Error('Invalid DM key version');
  const input = new File(source.uri);
  const reader = input.open(FileMode.ReadOnly);
  const size = reader.size;
  if (size === null || size > MAX_PLAINTEXT_BYTES) { reader.close(); throw new Error('DM attachments must be 50 MB or smaller'); }
  const attachmentId = hex(getRandomBytes(16));
  const output = new File(Paths.cache, `${attachmentId}.crdme`);
  const cipher = new AES(fileKey(secretBase64, conversationId, attachmentId));
  const gcm = new GCM(cipher);
  let writer: ReturnType<File['open']> | null = null;
  let completed = false;
  try {
    output.create();
    writer = output.open(FileMode.WriteOnly);
    await writer.writeBytes(join(MAGIC, fromHex(attachmentId), u32(keyVersion)));
    const chunks = Math.ceil(size / CHUNK_BYTES);
    const metadata = utf8ToBytes(JSON.stringify({ name: cleanName(source.name), mime: source.mime || 'application/octet-stream', size, chunks }));
    if (metadata.length > MAX_METADATA_BYTES) throw new Error('Attachment metadata is too large');
    const metaNonce = getRandomBytes(12);
    await writeRecord(writer, metaNonce, gcm.seal(metaNonce, metadata, aad(conversationId, attachmentId, keyVersion, 0, 'meta')));
    for (let i = 0; i < chunks; i++) {
      const plaintext = await readExact(reader, Math.min(CHUNK_BYTES, size - i * CHUNK_BYTES));
      const nonce = getRandomBytes(12);
      await writeRecord(writer, nonce, gcm.seal(nonce, plaintext, aad(conversationId, attachmentId, keyVersion, i + 1, 'data')));
    }
    completed = true;
    return { file: output, attachmentId };
  } finally {
    reader.close();
    writer?.close();
    if (!completed) { try { output.delete(); } catch { /* Cache cleanup is best effort. */ } }
    gcm.clean();
    cipher.clean();
  }
}

export async function decryptDmAttachment(
  encrypted: File, secretBase64: string, conversationId: string, attachmentId: string, keyVersion: number,
): Promise<{ file: File; name: string; mime: string; size: number }> {
  fromHex(attachmentId);
  const reader = encrypted.open(FileMode.ReadOnly);
  const encryptedSize = reader.size;
  if (encryptedSize === null || encryptedSize < HEADER_BYTES + 32 || encryptedSize > MAX_PLAINTEXT_BYTES + 64 * 1024) {
    reader.close();
    throw new Error('Invalid encrypted attachment size');
  }
  const cipher = new AES(fileKey(secretBase64, conversationId, attachmentId));
  const gcm = new GCM(cipher);
  let output: File | null = null;
  let writer: ReturnType<File['open']> | null = null;
  let completed = false;
  try {
    const header = await readExact(reader, HEADER_BYTES);
    if (hex(header.subarray(0, 8)) !== hex(MAGIC) || hex(header.subarray(8, 24)) !== attachmentId || readU32(header, 24) !== keyVersion) {
      throw new Error('Encrypted attachment belongs to a different file or key');
    }
    let consumed = HEADER_BYTES;
    const openRecord = async (maxBytes: number, index: number, kind: 'meta' | 'data'): Promise<Uint8Array> => {
      const recordHeader = await readExact(reader, 16);
      consumed += 16;
      const length = readU32(recordHeader, 12);
      if (length < 16 || length > maxBytes || consumed + length > encryptedSize) throw new Error('Invalid encrypted attachment record');
      const sealed = await readExact(reader, length);
      consumed += length;
      const opened = gcm.open(recordHeader.subarray(0, 12), sealed, aad(conversationId, attachmentId, keyVersion, index, kind));
      if (!opened) throw new Error('Encrypted attachment authentication failed');
      return opened;
    };
    const metadataBytes = await openRecord(MAX_METADATA_BYTES + 16, 0, 'meta');
    const metadata = parseManifest(metadataBytes);
    const size = metadata.size;
    const chunks = metadata.chunks;
    const mime = metadata.mime;
    const extension = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'application/pdf': '.pdf' } as Record<string, string>)[mime] ?? '.bin';
    output = new File(Paths.cache, `dm-open-${attachmentId}-${hex(getRandomBytes(8))}${extension}`);
    output.create();
    writer = output.open(FileMode.WriteOnly);
    for (let i = 0; i < chunks; i++) {
      const expected = Math.min(CHUNK_BYTES, size - i * CHUNK_BYTES);
      const plaintext = await openRecord(expected + 16, i + 1, 'data');
      if (plaintext.length !== expected) throw new Error('Invalid encrypted attachment chunk');
      await writer.writeBytes(plaintext);
    }
    if (consumed !== encryptedSize) throw new Error('Encrypted attachment has trailing data');
    completed = true;
    return { file: output, name: cleanName(metadata.name), mime, size };
  } finally {
    reader.close();
    writer?.close();
    if (!completed) { try { output?.delete(); } catch { /* Cache cleanup is best effort. */ } }
    gcm.clean();
    cipher.clean();
  }
}
