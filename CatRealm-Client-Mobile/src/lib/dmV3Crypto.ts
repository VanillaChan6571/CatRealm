import { AES } from '@stablelib/aes';
import { GCM } from '@stablelib/gcm';
import { hmac } from '@stablelib/hmac';
import { SHA256 } from '@stablelib/sha256';
import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { getRandomBytes } from 'expo-crypto';
import { utf8ToBytes } from '@/utils/dmCrypto';

export const DM_V3_SUITE = 'x25519-ml-kem-1024' as const;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP: Record<string, number> = Object.fromEntries([...ALPHABET].map((char, index) => [char, index]));

export function v3BytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const value = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(value >>> 18) & 63] + ALPHABET[(value >>> 12) & 63];
    out += i + 1 < bytes.length ? ALPHABET[(value >>> 6) & 63] : '=';
    out += i + 2 < bytes.length ? ALPHABET[value & 63] : '=';
  }
  return out;
}

export function v3Base64ToBytes(value: string, expectedLength?: number): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Invalid DM V3 base64');
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((value.length / 4) * 3 - padding);
  let offset = 0;
  for (let i = 0; i < value.length; i += 4) {
    const chunk = (LOOKUP[value[i]] << 18) | (LOOKUP[value[i + 1]] << 12)
      | ((value[i + 2] === '=' ? 0 : LOOKUP[value[i + 2]]) << 6)
      | (value[i + 3] === '=' ? 0 : LOOKUP[value[i + 3]]);
    if (offset < out.length) out[offset++] = (chunk >>> 16) & 255;
    if (offset < out.length) out[offset++] = (chunk >>> 8) & 255;
    if (offset < out.length) out[offset++] = chunk & 255;
  }
  if (v3BytesToBase64(out) !== value || (expectedLength !== undefined && out.length !== expectedLength)) {
    throw new Error('Invalid DM V3 base64 length or encoding');
  }
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sha256(input: Uint8Array): Uint8Array {
  return new SHA256().update(input).digest();
}

function context(conversationId: string, keyVersion: number, recipientDeviceId: string, epk: string, kemCt: string): Uint8Array {
  return utf8ToBytes(JSON.stringify([
    'catrealm:dm-wrap:v3', DM_V3_SUITE, conversationId, keyVersion, recipientDeviceId, epk, kemCt,
  ]));
}

function deriveWrapKey(ecdhSecret: Uint8Array, kemSecret: Uint8Array, aad: Uint8Array): Uint8Array {
  if (ecdhSecret.length !== 32 || kemSecret.length !== 32) throw new Error('Invalid DM V3 shared secret');
  const ikm = concat(new Uint8Array([0, 32]), ecdhSecret, new Uint8Array([0, 32]), kemSecret);
  const salt = sha256(aad);
  const prk = hmac(SHA256, salt, ikm);
  const key = hmac(SHA256, prk, concat(utf8ToBytes('catrealm:dm-wrap:v3:aes-256-gcm'), new Uint8Array([1])));
  ikm.fill(0);
  prk.fill(0);
  return key;
}

export type DMV3Envelope = {
  v: 3;
  suite: typeof DM_V3_SUITE;
  epk: string;
  kemCt: string;
  iv: string;
  ciphertext: string;
};

export function wrapV3ConversationSecret(
  secretBase64: string,
  recipientX25519PublicKey: string,
  recipientKemPublicKey: string,
  conversationId: string,
  keyVersion: number,
  recipientDeviceId: string,
): string {
  const secret = v3Base64ToBytes(secretBase64, 32);
  const ephemeral = getRandomBytes(32);
  const epk = v3BytesToBase64(x25519.getPublicKey(ephemeral));
  const ecdhSecret = x25519.getSharedSecret(ephemeral, v3Base64ToBytes(recipientX25519PublicKey, 32));
  const { cipherText, sharedSecret: kemSecret } = ml_kem1024.encapsulate(
    v3Base64ToBytes(recipientKemPublicKey, 1568), getRandomBytes(32),
  );
  const kemCt = v3BytesToBase64(cipherText);
  const aad = context(conversationId, keyVersion, recipientDeviceId, epk, kemCt);
  const key = deriveWrapKey(ecdhSecret, kemSecret, aad);
  const iv = getRandomBytes(12);
  const aes = new AES(key);
  const gcm = new GCM(aes);
  try {
    const ciphertext = gcm.seal(iv, secret, aad);
    return JSON.stringify({ v: 3, suite: DM_V3_SUITE, epk, kemCt,
      iv: v3BytesToBase64(iv), ciphertext: v3BytesToBase64(ciphertext) } satisfies DMV3Envelope);
  } finally {
    gcm.clean();
    aes.clean();
    ephemeral.fill(0);
    ecdhSecret.fill(0);
    kemSecret.fill(0);
    key.fill(0);
  }
}

export function unwrapV3ConversationSecret(
  wrapped: string,
  conversationId: string,
  keyVersion: number,
  recipientDeviceId: string,
  recipientX25519PrivateKey: Uint8Array,
  recipientKemSeed: Uint8Array,
): string {
  const envelope = JSON.parse(wrapped) as DMV3Envelope;
  if (envelope.v !== 3 || envelope.suite !== DM_V3_SUITE) throw new Error('Unsupported DM V3 envelope');
  const epk = v3Base64ToBytes(envelope.epk, 32);
  const kemCt = v3Base64ToBytes(envelope.kemCt, 1568);
  const iv = v3Base64ToBytes(envelope.iv, 12);
  const ciphertext = v3Base64ToBytes(envelope.ciphertext, 48);
  if (recipientKemSeed.length !== 64 || recipientX25519PrivateKey.length !== 32) {
    throw new Error('Invalid local DM V3 private key');
  }
  const ecdhSecret = x25519.getSharedSecret(recipientX25519PrivateKey, epk);
  const expanded = ml_kem1024.keygen(recipientKemSeed);
  const kemSecret = ml_kem1024.decapsulate(kemCt, expanded.secretKey);
  const aad = context(conversationId, keyVersion, recipientDeviceId, envelope.epk, envelope.kemCt);
  const key = deriveWrapKey(ecdhSecret, kemSecret, aad);
  const aes = new AES(key);
  const gcm = new GCM(aes);
  try {
    const opened = gcm.open(iv, ciphertext, aad);
    if (!opened || opened.length !== 32) throw new Error('Failed to unwrap DM V3 key');
    return v3BytesToBase64(opened);
  } finally {
    gcm.clean();
    aes.clean();
    expanded.secretKey.fill(0);
    ecdhSecret.fill(0);
    kemSecret.fill(0);
    key.fill(0);
  }
}

export type DMV3RosterDevice = {
  id: string;
  userId: string;
  dmTrustState: string;
  dmPublicKey: string | null;
  dmPqPublicKey?: string | null;
};
export type DMV3WrappedKey = { deviceId: string; wrappedConversationSecret: string };

export function v3RosterHash(devices: DMV3RosterDevice[]): string {
  const roster = devices.filter((device) => device.dmTrustState === 'trusted')
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map((device) => ({ deviceId: device.id, userId: device.userId,
      dmPublicKey: device.dmPublicKey, dmPqPublicKey: device.dmPqPublicKey }));
  return v3BytesToBase64(sha256(utf8ToBytes(JSON.stringify(roster))));
}

export function v3EnvelopesHash(wrappedKeys: DMV3WrappedKey[]): string {
  const sorted = [...wrappedKeys].sort((a, b) => a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0)
    .map((entry) => ({ deviceId: entry.deviceId, wrappedConversationSecret: entry.wrappedConversationSecret }));
  return v3BytesToBase64(sha256(utf8ToBytes(JSON.stringify(sorted))));
}

export function v3KeyCommitment(secretBase64: string): string {
  return v3BytesToBase64(sha256(v3Base64ToBytes(secretBase64, 32)));
}

export type DMV3ProposalTranscript = {
  conversationId: string;
  proposalId: string;
  proposerUserId: string;
  sourceKeyVersion: number;
  targetKeyVersion: number;
  rosterHash: string;
  keyCommitment: string;
  envelopesHash: string;
};

function proposalTranscript(proposal: DMV3ProposalTranscript): string {
  return `catrealm:dm-v3-proposal:v1:${proposal.conversationId}:${proposal.proposalId}:${proposal.proposerUserId}:${proposal.sourceKeyVersion}:${proposal.targetKeyVersion}:${DM_V3_SUITE}:${proposal.rosterHash}:${proposal.keyCommitment}:${proposal.envelopesHash}`;
}

export function v3ProposalMac(v2SecretBase64: string, proposal: DMV3ProposalTranscript): string {
  return v3BytesToBase64(hmac(SHA256, v3Base64ToBytes(v2SecretBase64, 32), utf8ToBytes(proposalTranscript(proposal))));
}

export function v3AcceptanceMac(v2SecretBase64: string, proposal: DMV3ProposalTranscript, acceptorUserId: string): string {
  return v3BytesToBase64(hmac(SHA256, v3Base64ToBytes(v2SecretBase64, 32),
    utf8ToBytes(`catrealm:dm-v3-accept:v1:${proposalTranscript(proposal)}:${acceptorUserId}`)));
}

export function v3MacEquals(expected: string, actual: string): boolean {
  const a = v3Base64ToBytes(expected, 32);
  const b = v3Base64ToBytes(actual, 32);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
