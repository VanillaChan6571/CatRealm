import { base64ToBytes } from './base64';

const MAGIC = new TextEncoder().encode('CRDMF001');
const CHUNK_BYTES = 256 * 1024;
const MAX_PLAINTEXT_BYTES = 50 * 1024 * 1024;
const HEADER_BYTES = 28;
const RECORD_HEADER_BYTES = 16;
const MAX_METADATA_BYTES = 4096;
export const DM_ATTACHMENT_METADATA_PROBE_BYTES = HEADER_BYTES + RECORD_HEADER_BYTES + MAX_METADATA_BYTES + 16;

export type DecryptedDmAttachment = { blob: Blob; name: string; mime: string; size: number };
export type DmAttachmentMetadata = Omit<DecryptedDmAttachment, 'blob'> & { chunks: number };

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function bytesFromHex(value: string): Uint8Array {
  if (!/^[0-9a-f]{32}$/.test(value)) throw new Error('Invalid attachment ID');
  return Uint8Array.from(value.match(/../g)!, (part) => Number.parseInt(part, 16));
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, false);
  return bytes;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
}

function aad(conversationId: string, attachmentId: string, keyVersion: number, recordIndex: number, kind: 'meta' | 'data'): Uint8Array {
  return new TextEncoder().encode(`catrealm:dm-attachment:v1:${conversationId}:${attachmentId}:${keyVersion}:${recordIndex}:${kind}`);
}

async function fileKey(secretBase64: string, conversationId: string, attachmentId: string): Promise<CryptoKey> {
  const secret = base64ToBytes(secretBase64);
  if (secret.length !== 32) throw new Error('Invalid DM conversation key');
  const material = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(conversationId),
    info: new TextEncoder().encode(`catrealm:dm-attachment:v1:${attachmentId}`),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function record(nonce: Uint8Array, sealed: Uint8Array): BlobPart[] {
  return [nonce as BlobPart, u32(sealed.length) as BlobPart, sealed as BlobPart];
}

function cleanName(value: string): string {
  return Array.from(value, (char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    return char === '/' || char === '\\' || codePoint < 32 || codePoint === 127 ? '_' : char;
  }).join('').slice(0, 255) || 'Attachment';
}

function parseMetadata(metadataBytes: Uint8Array): DmAttachmentMetadata {
  let metadata: { name?: unknown; mime?: unknown; size?: unknown; chunks?: unknown };
  try { metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadataBytes)); }
  catch { throw new Error('Invalid encrypted attachment metadata'); }
  if (typeof metadata.name !== 'string' || typeof metadata.mime !== 'string'
    || !Number.isInteger(metadata.size) || (metadata.size as number) < 0 || (metadata.size as number) > MAX_PLAINTEXT_BYTES
    || metadata.chunks !== Math.ceil((metadata.size as number) / CHUNK_BYTES)) throw new Error('Invalid encrypted attachment manifest');
  const mime = /^(image\/(?:jpeg|png|webp|gif|avif)|video\/(?:mp4|webm)|audio\/[a-z0-9.+-]+|application\/(?:pdf|zip|json)|text\/(?:plain|markdown|csv))$/i.test(metadata.mime)
    ? metadata.mime : 'application/octet-stream';
  return { name: cleanName(metadata.name), mime, size: metadata.size as number, chunks: metadata.chunks as number };
}

function assertHeader(header: Uint8Array, attachmentId: string, keyVersion: number): void {
  if (header.length !== HEADER_BYTES || hex(header.subarray(0, 8)) !== hex(MAGIC)
    || hex(header.subarray(8, 24)) !== attachmentId || readU32(header, 24) !== keyVersion) {
    throw new Error('Encrypted attachment belongs to a different file or key');
  }
}

/** Authenticate just the first record from a bounded HTTP Range response. */
export async function decryptDmAttachmentMetadataPrefix(
  prefix: Blob, secretBase64: string, conversationId: string, attachmentId: string, keyVersion: number,
): Promise<DmAttachmentMetadata> {
  bytesFromHex(attachmentId);
  if (prefix.size < HEADER_BYTES + RECORD_HEADER_BYTES + 16 || prefix.size > DM_ATTACHMENT_METADATA_PROBE_BYTES) {
    throw new Error('Invalid encrypted attachment metadata prefix');
  }
  const bytes = new Uint8Array(await prefix.arrayBuffer());
  assertHeader(bytes.subarray(0, HEADER_BYTES), attachmentId, keyVersion);
  const length = readU32(bytes, HEADER_BYTES + 12);
  const start = HEADER_BYTES + RECORD_HEADER_BYTES;
  if (length < 16 || length > MAX_METADATA_BYTES + 16 || start + length > bytes.length) {
    throw new Error('Invalid encrypted attachment metadata record');
  }
  const key = await fileKey(secretBase64, conversationId, attachmentId);
  const metadata = new Uint8Array(await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.subarray(HEADER_BYTES, HEADER_BYTES + 12) as BufferSource,
    additionalData: aad(conversationId, attachmentId, keyVersion, 0, 'meta') as BufferSource,
  }, key, bytes.subarray(start, start + length) as BufferSource));
  return parseMetadata(metadata);
}

export async function encryptDmAttachment(
  file: File, secretBase64: string, conversationId: string, keyVersion: number,
): Promise<{ file: File; attachmentId: string }> {
  if (!Number.isInteger(keyVersion) || keyVersion < 1 || keyVersion > 0xffffffff) throw new Error('Invalid DM key version');
  if (file.size > MAX_PLAINTEXT_BYTES) throw new Error('DM attachments must be 50 MB or smaller');
  const attachmentId = hex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await fileKey(secretBase64, conversationId, attachmentId);
  const chunks = Math.ceil(file.size / CHUNK_BYTES);
  const metadata = new TextEncoder().encode(JSON.stringify({ name: cleanName(file.name), mime: file.type || 'application/octet-stream', size: file.size, chunks }));
  if (metadata.length > MAX_METADATA_BYTES) throw new Error('Attachment metadata is too large');
  const header = new Uint8Array(HEADER_BYTES);
  header.set(MAGIC, 0);
  header.set(bytesFromHex(attachmentId), 8);
  header.set(u32(keyVersion), 24);
  const parts: BlobPart[] = [header as BlobPart];
  const metadataNonce = crypto.getRandomValues(new Uint8Array(12));
  const sealedMetadata = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: metadataNonce as BufferSource, additionalData: aad(conversationId, attachmentId, keyVersion, 0, 'meta') as BufferSource }, key, metadata as BufferSource));
  parts.push(...record(metadataNonce, sealedMetadata));
  for (let i = 0; i < chunks; i++) {
    const start = i * CHUNK_BYTES;
    const plaintext = await file.slice(start, Math.min(start + CHUNK_BYTES, file.size)).arrayBuffer();
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad(conversationId, attachmentId, keyVersion, i + 1, 'data') as BufferSource }, key, plaintext));
    parts.push(...record(nonce, sealed));
  }
  return { file: new File(parts, `${attachmentId}.crdme`, { type: 'application/octet-stream' }), attachmentId };
}

export async function decryptDmAttachment(
  encrypted: Blob, secretBase64: string, conversationId: string, attachmentId: string, keyVersion: number,
): Promise<DecryptedDmAttachment> {
  bytesFromHex(attachmentId);
  if (encrypted.size < HEADER_BYTES + RECORD_HEADER_BYTES + 16 || encrypted.size > MAX_PLAINTEXT_BYTES + 64 * 1024) throw new Error('Invalid encrypted attachment size');
  const header = new Uint8Array(await encrypted.slice(0, HEADER_BYTES).arrayBuffer());
  assertHeader(header, attachmentId, keyVersion);
  const key = await fileKey(secretBase64, conversationId, attachmentId);
  let offset = HEADER_BYTES;
  const openRecord = async (maxLength: number, index: number, kind: 'meta' | 'data'): Promise<Uint8Array> => {
    if (offset + RECORD_HEADER_BYTES > encrypted.size) throw new Error('Truncated encrypted attachment');
    const recordHeader = new Uint8Array(await encrypted.slice(offset, offset + RECORD_HEADER_BYTES).arrayBuffer());
    offset += RECORD_HEADER_BYTES;
    const length = readU32(recordHeader, 12);
    if (length < 16 || length > maxLength || offset + length > encrypted.size) throw new Error('Invalid encrypted attachment record');
    const sealed = await encrypted.slice(offset, offset + length).arrayBuffer();
    offset += length;
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: recordHeader.subarray(0, 12) as BufferSource, additionalData: aad(conversationId, attachmentId, keyVersion, index, kind) as BufferSource }, key, sealed));
  };
  const metadataBytes = await openRecord(MAX_METADATA_BYTES + 16, 0, 'meta');
  const metadata = parseMetadata(metadataBytes);
  const { size, chunks } = metadata;
  const parts: BlobPart[] = [];
  for (let i = 0; i < chunks; i++) {
    const expectedBytes = Math.min(CHUNK_BYTES, size - i * CHUNK_BYTES);
    const plaintext = await openRecord(expectedBytes + 16, i + 1, 'data');
    if (plaintext.length !== expectedBytes) throw new Error('Invalid encrypted attachment chunk');
    parts.push(plaintext as BlobPart);
  }
  if (offset !== encrypted.size) throw new Error('Encrypted attachment has trailing data');
  return { blob: new Blob(parts, { type: metadata.mime }), name: metadata.name, mime: metadata.mime, size };
}
