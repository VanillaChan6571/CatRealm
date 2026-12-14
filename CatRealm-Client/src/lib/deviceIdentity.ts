import { createAuthenticatedApi } from './authApi';
import { x25519 } from '@noble/curves/ed25519.js';
import { forgetLocalPqDeviceKey, getExistingLocalPqPublicKey, getLocalPqPublicKey } from './pqDeviceKeys';
import { clearLegacyPlaintextDMSecrets } from './legacyDMSecretStorage';

const DEVICE_ID_KEY = 'catrealm.device-id';
const DEVICE_NAME_KEY = 'catrealm.device-name';
const DEVICE_DM_PRIVATE_KEY = 'catrealm.device-dm-private-key';
const DEVICE_NOTIFICATION_PRIVATE_KEY = 'catrealm.device-notification-private-key';

export type UserDevice = {
  id: string;
  deviceName: string;
  platform: 'desktop' | 'web' | 'ios' | 'android';
  browserName: string | null;
  dmTrustState: 'untrusted' | 'trusted' | 'revoked';
  deviceSecurity: 'software_protected' | 'passkey_protected' | 'security_key_protected' | 'platform_protected';
  boundWebAuthnCredentialId: string | null;
  lastProofAt: number | null;
  proofRequiredOnLaunch: boolean;
  trustedAt: number | null;
  trustedByDeviceId: string | null;
  pushCapable: boolean;
  dmPqPublicKey?: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
};

function browserName() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Browser';
}

function bytesToBase64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

function base64ToBytes(value: string) {
  const raw = atob(value);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

// Private keys are stored per device id. Several accounts can share this
// device, and each account's session may name a different device id; one
// shared slot meant switching accounts replaced (and lost) the previous
// account's key, so its trusted device could no longer decrypt.
function deviceKeyStorageKey(baseKey: string, deviceId: string) {
  return `${baseKey}.${deviceId}`;
}

function getOrCreatePrivateKey(baseKey: string) {
  const deviceId = getLocalDeviceId();
  const storageKey = deviceKeyStorageKey(baseKey, deviceId);
  let existing = localStorage.getItem(storageKey);
  if (!existing) {
    // Migrate the old single-slot key: it belonged to whichever device id was
    // stored when it was made, which is the current one.
    const legacy = localStorage.getItem(baseKey);
    if (legacy) {
      localStorage.setItem(storageKey, legacy);
      localStorage.removeItem(baseKey);
      existing = legacy;
    }
  }
  if (existing) return base64ToBytes(existing);
  const next = x25519.utils.randomSecretKey();
  localStorage.setItem(storageKey, bytesToBase64(next));
  return next;
}

function readExistingPrivateKey(baseKey: string): Uint8Array | null {
  // Do not create a device id or migrate the legacy key on a diagnostic or
  // decrypt path. Registration remains responsible for creating new keys.
  const deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) return null;
  const encoded = localStorage.getItem(deviceKeyStorageKey(baseKey, deviceId))
    ?? localStorage.getItem(baseKey);
  if (!encoded) return null;
  try {
    const key = base64ToBytes(encoded);
    if (key.length === 32 && bytesToBase64(key) === encoded) return key;
  } catch { /* Report the same unavailable state for malformed local data. */ }
  throw new Error('The local X25519 DM key is invalid. Keep this device data for recovery.');
}

export function requireExistingLocalDmPrivateKey(): Uint8Array {
  const key = readExistingPrivateKey(DEVICE_DM_PRIVATE_KEY);
  if (!key) throw new Error('The local X25519 DM key is unavailable. Re-approve this device.');
  return key;
}

export function getExistingLocalDmPublicKey(): string | null {
  const key = readExistingPrivateKey(DEVICE_DM_PRIVATE_KEY);
  if (!key) return null;
  try {
    return bytesToBase64(x25519.getPublicKey(key));
  } finally {
    key.fill(0);
  }
}

export type LocalDMDevicePublicKeyStatus = 'match' | 'mismatch' | 'missing-local' | 'missing-server' | 'unavailable';

// Compare only the current device's public keys. No private key is generated,
// stored, or returned, and the result contains no key material.
export async function compareLocalDmDevicePublicKeys(serverDevice: {
  id: string;
  dmPublicKey: string | null;
  dmPqPublicKey?: string | null;
}): Promise<{ deviceIdMatches: boolean; x25519: LocalDMDevicePublicKeyStatus; mlKem1024: LocalDMDevicePublicKeyStatus }> {
  const deviceIdMatches = !!serverDevice.id && localStorage.getItem(DEVICE_ID_KEY) === serverDevice.id;
  if (!deviceIdMatches) return { deviceIdMatches, x25519: 'missing-local', mlKem1024: 'missing-local' };
  const compare = (local: string | null, server: string | null | undefined): LocalDMDevicePublicKeyStatus => {
    if (!local) return 'missing-local';
    if (!server) return 'missing-server';
    return local === server ? 'match' : 'mismatch';
  };
  let x25519Status: LocalDMDevicePublicKeyStatus;
  try {
    x25519Status = compare(getExistingLocalDmPublicKey(), serverDevice.dmPublicKey);
  } catch {
    x25519Status = 'unavailable';
  }
  let mlKem1024Status: LocalDMDevicePublicKeyStatus;
  try {
    const pqPublicKey = await getExistingLocalPqPublicKey(serverDevice.id);
    mlKem1024Status = compare(pqPublicKey ? bytesToBase64(pqPublicKey) : null, serverDevice.dmPqPublicKey);
  } catch {
    mlKem1024Status = 'unavailable';
  }
  return { deviceIdMatches, x25519: x25519Status, mlKem1024: mlKem1024Status };
}

export function getLocalDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function clearLocalDeviceIdentity(userId?: string) {
  const deviceId = localStorage.getItem(DEVICE_ID_KEY);
  clearLegacyPlaintextDMSecrets();
  if (deviceId) {
    // Only this device id's keys: other accounts' devices on this machine keep theirs.
    localStorage.removeItem(deviceKeyStorageKey(DEVICE_DM_PRIVATE_KEY, deviceId));
    localStorage.removeItem(deviceKeyStorageKey(DEVICE_NOTIFICATION_PRIVATE_KEY, deviceId));
    void forgetLocalPqDeviceKey(deviceId).catch((error) => {
      console.warn('[DM] Could not remove the local ML-KEM device key', error);
    });
  }
  // The session proof secret can also identify another account's device on
  // this browser; a scoped removal must leave it available for that account.
  if (!userId) localStorage.removeItem('catrealm.device-session-secret');
  localStorage.removeItem(DEVICE_ID_KEY);
  localStorage.removeItem(DEVICE_NAME_KEY);
  localStorage.removeItem(DEVICE_DM_PRIVATE_KEY);
  localStorage.removeItem(DEVICE_NOTIFICATION_PRIVATE_KEY);
}

export async function getLocalDeviceDescriptor() {
  const platform = window.electron ? 'desktop' : 'web';
  const fallbackName = window.electron ? 'Desktop App' : `${browserName()} on web`;
  const dmPrivateKey = getOrCreatePrivateKey(DEVICE_DM_PRIVATE_KEY);
  const notificationPrivateKey = getOrCreatePrivateKey(DEVICE_NOTIFICATION_PRIVATE_KEY);
  const dmPqPublicKey = await getLocalPqPublicKey(getLocalDeviceId());
  return {
    deviceId: getLocalDeviceId(),
    deviceName: localStorage.getItem(DEVICE_NAME_KEY) || fallbackName,
    platform,
    browserName: platform === 'web' ? browserName() : null,
    dmPublicKey: bytesToBase64(x25519.getPublicKey(dmPrivateKey)),
    dmPqPublicKey: bytesToBase64(dmPqPublicKey),
    notificationPublicKey: bytesToBase64(x25519.getPublicKey(notificationPrivateKey)),
    dmAttachmentE2eeV1: true,
  } as const;
}

export async function registerCurrentDevice() {
  const descriptor = await getLocalDeviceDescriptor();
  const res = await createAuthenticatedApi().post<{ device: UserDevice }>('/api/devices/register', descriptor);
  return res.data.device;
}

export function getLocalDmPrivateKey() {
  return getOrCreatePrivateKey(DEVICE_DM_PRIVATE_KEY);
}

export function getLocalNotificationPrivateKey() {
  return getOrCreatePrivateKey(DEVICE_NOTIFICATION_PRIVATE_KEY);
}
