import { openDB, type DBSchema } from 'idb';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

type StoredSeed = {
  deviceId: string;
  wrappingKey: CryptoKey;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
};

interface PQDeviceDB extends DBSchema {
  keys: { key: string; value: StoredSeed };
}

const seedContext = (deviceId: string) =>
  new TextEncoder().encode(`catrealm:device-ml-kem-1024-seed:v1:${deviceId}`);

function databaseName(deviceId: string) {
  return `catrealm-device-ml-kem-1024-${deviceId}`;
}

async function openKeyDatabase(deviceId: string) {
  return openDB<PQDeviceDB>(databaseName(deviceId), 1, {
    upgrade(db) { db.createObjectStore('keys'); },
  });
}

async function readSeed(deviceId: string, createIfMissing: boolean): Promise<Uint8Array | null> {
  const db = await openKeyDatabase(deviceId);
  try {
    let record = await db.get('keys', 'seed');
    if (!record) {
      if (!createIfMissing) return null;
      const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const seed = crypto.getRandomValues(new Uint8Array(64));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({
        name: 'AES-GCM', iv: iv as BufferSource,
        additionalData: seedContext(deviceId) as BufferSource,
      }, wrappingKey, seed as BufferSource);
      const candidate: StoredSeed = { deviceId, wrappingKey, iv, ciphertext };
      try {
        await db.add('keys', candidate, 'seed');
        return seed;
      } catch (error) {
        seed.fill(0);
        if ((error as { name?: string }).name !== 'ConstraintError') throw error;
        record = await db.get('keys', 'seed');
      }
    }
    if (!record || record.deviceId !== deviceId || record.iv.length !== 12) {
      throw new Error('The protected ML-KEM device key is unavailable. Re-approve this device.');
    }
    const seed = new Uint8Array(await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: record.iv as BufferSource,
      additionalData: seedContext(deviceId) as BufferSource,
    }, record.wrappingKey, record.ciphertext));
    if (seed.length !== 64) throw new Error('Invalid ML-KEM device seed');
    return seed;
  } finally {
    db.close();
  }
}

export async function getLocalPqPublicKey(deviceId: string): Promise<Uint8Array> {
  const seed = await readSeed(deviceId, true);
  if (!seed) throw new Error('The protected ML-KEM device key is unavailable. Re-approve this device.');
  try {
    return ml_kem1024.keygen(seed).publicKey;
  } finally {
    seed.fill(0);
  }
}

// Diagnostics must not silently register a replacement key for an existing
// device whose Central envelopes were encrypted for its original public key.
export async function getExistingLocalPqPublicKey(deviceId: string): Promise<Uint8Array | null> {
  const seed = await readSeed(deviceId, false);
  if (!seed) return null;
  try {
    return ml_kem1024.keygen(seed).publicKey;
  } finally {
    seed.fill(0);
  }
}

export async function decapsulateForCurrentDevice(deviceId: string, cipherText: Uint8Array): Promise<Uint8Array> {
  if (cipherText.length !== 1568) throw new Error('Invalid ML-KEM-1024 ciphertext');
  const seed = await readSeed(deviceId, false);
  if (!seed) throw new Error('The protected ML-KEM device key is unavailable. Re-approve this device.');
  try {
    const keyPair = ml_kem1024.keygen(seed);
    try {
      return ml_kem1024.decapsulate(cipherText, keyPair.secretKey);
    } finally {
      keyPair.secretKey.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}

export async function forgetLocalPqDeviceKey(deviceId: string): Promise<void> {
  const db = await openKeyDatabase(deviceId);
  try { await db.delete('keys', 'seed'); } finally { db.close(); }
}
