import { base64ToBytes as base64ToArray, bytesToBase64 as arrayToBase64 } from './base64';

export type DMV2Payload = {
  v: 2;
  alg: 'aes-256-gcm';
  kid: number;
  iv: string;
  ciphertext: string;
  createdAt: number;
};

async function deriveV2ConversationKey(conversationSecretBase64: string, conversationId: string): Promise<CryptoKey> {
  const secret = base64ToArray(conversationSecretBase64);
  const keyMaterial = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(conversationId),
      info: new TextEncoder().encode('catrealm:dm:v2'),
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function verifyDMV2Payload(encryptedPayload: string): boolean {
  try {
    const payload = JSON.parse(encryptedPayload) as Partial<DMV2Payload>;
    return payload.v === 2
      && payload.alg === 'aes-256-gcm'
      && Number.isInteger(payload.kid)
      && typeof payload.iv === 'string'
      && typeof payload.ciphertext === 'string'
      && typeof payload.createdAt === 'number';
  } catch {
    return false;
  }
}

export function getDMPayloadVersion(encryptedPayload: string): 2 | null {
  return verifyDMV2Payload(encryptedPayload) ? 2 : null;
}

export async function encryptDMV2(
  plaintext: string,
  conversationSecretBase64: string,
  conversationId: string,
  keyVersion: number,
): Promise<string> {
  const key = await deriveV2ConversationKey(conversationSecretBase64, conversationId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    new TextEncoder().encode(plaintext),
  );
  return JSON.stringify({
    v: 2,
    alg: 'aes-256-gcm',
    kid: keyVersion,
    iv: arrayToBase64(iv),
    ciphertext: arrayToBase64(new Uint8Array(ciphertext)),
    createdAt: Math.floor(Date.now() / 1000),
  } satisfies DMV2Payload);
}

export async function decryptDMV2(
  encryptedPayload: string,
  conversationSecretBase64: string,
  conversationId: string,
): Promise<string> {
  if (!verifyDMV2Payload(encryptedPayload)) throw new Error('Invalid v2 encrypted payload');
  const payload = JSON.parse(encryptedPayload) as DMV2Payload;
  const key = await deriveV2ConversationKey(conversationSecretBase64, conversationId);
  const plaintextBytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToArray(payload.iv) as BufferSource },
    key,
    base64ToArray(payload.ciphertext) as BufferSource,
  );
  return new TextDecoder().decode(plaintextBytes);
}
