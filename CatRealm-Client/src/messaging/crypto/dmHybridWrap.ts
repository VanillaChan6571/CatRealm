import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { getLocalDeviceId, requireExistingLocalDmPrivateKey } from '../../lib/deviceIdentity';
import { decapsulateForCurrentDevice } from '../../lib/pqDeviceKeys';
import { base64ToBytes, bytesToBase64 } from './base64';

export const DM_V3_SUITE = 'x25519-ml-kem-1024';
const INFO = new TextEncoder().encode('catrealm:dm-wrap:v3:aes-256-gcm');

export type DMV3WrappedSecret = {
  v: 3;
  suite: typeof DM_V3_SUITE;
  epk: string;
  kemCt: string;
  iv: string;
  ciphertext: string;
};

function decodeCanonicalBase64(value: string, expectedBytes: number): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('Invalid V3 key encoding');
  const bytes = base64ToBytes(value);
  if (bytes.length !== expectedBytes || bytesToBase64(bytes) !== value) throw new Error('Invalid V3 key length or encoding');
  return bytes;
}

function contextBytes(conversationId: string, keyVersion: number, deviceId: string, epk: string, kemCt: string) {
  if (!conversationId || !deviceId || !Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Invalid V3 wrapping context');
  }
  return new TextEncoder().encode(JSON.stringify([
    'catrealm:dm-wrap:v3', DM_V3_SUITE, conversationId, keyVersion, deviceId, epk, kemCt,
  ]));
}

async function deriveV3WrapKey(xShared: Uint8Array, pqShared: Uint8Array, context: Uint8Array) {
  if (xShared.length !== 32 || pqShared.length !== 32 || xShared.every((byte) => byte === 0)) {
    throw new Error('Invalid V3 shared secret');
  }
  const materialBytes = new Uint8Array(68);
  materialBytes.set([0, 32], 0);
  materialBytes.set(xShared, 2);
  materialBytes.set([0, 32], 34);
  materialBytes.set(pqShared, 36);
  try {
    const material = await crypto.subtle.importKey('raw', materialBytes as BufferSource, 'HKDF', false, ['deriveKey']);
    const salt = await crypto.subtle.digest('SHA-256', context as BufferSource);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO as BufferSource },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally {
    materialBytes.fill(0);
  }
}

export async function wrapDMSecretV3(secretBase64: string, recipientX25519PublicKey: string,
  recipientPqPublicKey: string, conversationId: string, keyVersion: number, recipientDeviceId: string) {
  const secret = decodeCanonicalBase64(secretBase64, 32);
  const xPublicKey = decodeCanonicalBase64(recipientX25519PublicKey, 32);
  const pqPublicKey = decodeCanonicalBase64(recipientPqPublicKey, 1568);
  const ephemeralPrivateKey = x25519.utils.randomSecretKey();
  try {
    const epk = bytesToBase64(x25519.getPublicKey(ephemeralPrivateKey));
    const xShared = x25519.getSharedSecret(ephemeralPrivateKey, xPublicKey);
    const { cipherText, sharedSecret: pqShared } = ml_kem1024.encapsulate(pqPublicKey);
    const kemCt = bytesToBase64(cipherText);
    try {
      const context = contextBytes(conversationId, keyVersion, recipientDeviceId, epk, kemCt);
      const key = await deriveV3WrapKey(xShared, pqShared, context);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
        name: 'AES-GCM', iv: iv as BufferSource, additionalData: context as BufferSource,
      }, key, secret as BufferSource));
      return JSON.stringify({ v: 3, suite: DM_V3_SUITE, epk, kemCt,
        iv: bytesToBase64(iv), ciphertext: bytesToBase64(ciphertext) } satisfies DMV3WrappedSecret);
    } finally {
      xShared.fill(0);
      pqShared.fill(0);
    }
  } finally {
    ephemeralPrivateKey.fill(0);
  }
}

export async function unwrapDMSecretV3(wrapped: string, conversationId: string, keyVersion: number): Promise<string> {
  const envelope = JSON.parse(wrapped) as Partial<DMV3WrappedSecret>;
  if (envelope.v !== 3 || envelope.suite !== DM_V3_SUITE) throw new Error('Unsupported V3 key envelope');
  const epk = decodeCanonicalBase64(envelope.epk!, 32);
  const kemCt = decodeCanonicalBase64(envelope.kemCt!, 1568);
  const iv = decodeCanonicalBase64(envelope.iv!, 12);
  const ciphertext = decodeCanonicalBase64(envelope.ciphertext!, 48);
  const deviceId = getLocalDeviceId();
  const context = contextBytes(conversationId, keyVersion, deviceId, envelope.epk!, envelope.kemCt!);
  const xShared = x25519.getSharedSecret(requireExistingLocalDmPrivateKey(), epk);
  let pqShared: Uint8Array | null = null;
  try {
    pqShared = await decapsulateForCurrentDevice(deviceId, kemCt);
    const key = await deriveV3WrapKey(xShared, pqShared, context);
    const secret = new Uint8Array(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: iv as BufferSource, additionalData: context as BufferSource,
    }, key, ciphertext as BufferSource));
    if (secret.length !== 32) throw new Error('Invalid V3 conversation secret');
    return bytesToBase64(secret);
  } finally {
    xShared.fill(0);
    pqShared?.fill(0);
  }
}
