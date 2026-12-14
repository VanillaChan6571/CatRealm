import { create } from 'zustand';
import { x25519 } from '@noble/curves/ed25519.js';
import { createAuthenticatedApi } from '../../lib/authApi';
import { getLocalDeviceId, requireExistingLocalDmPrivateKey } from '../../lib/deviceIdentity';
import { getAllConversations } from '../persistence/dmStorage';
import { getVaultConversationSecret, saveVaultConversationSecret } from '../../lib/dmKeyVault';
import { useAuthStore } from '../../stores/authStore';

import { bytesToBase64, base64ToBytes } from './base64';
import { logDMKeyDebug, logDMKeyError } from './dmKeyDebug';
import { unwrapDMSecretV3, wrapDMSecretV3 } from './dmHybridWrap';
import { commitDMV3Secret, dmV3AcceptanceTranscript, dmV3ProposalTranscript,
  hashDMV3Envelopes, hashDMV3Roster, signDMV3Mac, verifyDMV3Mac,
  type DMV3UpgradeProposal, type WrappedKeyEntry } from './dmV3UpgradeCrypto';

export type { DMV3UpgradeProposal } from './dmV3UpgradeCrypto';

declare const __CATREALM_DM_V3_INITIATION_ENABLED__: boolean;

const RECENT_DEVICE_TRUST_MS = 24 * 60 * 60 * 1000;

export function canInitiateDMV3(): boolean {
  // Vitest has a separate config without this build constant. Its fallback
  // matches the V3-enabled 1.9.9 production build.
  return typeof __CATREALM_DM_V3_INITIATION_ENABLED__ === 'boolean'
    ? __CATREALM_DM_V3_INITIATION_ENABLED__
    : true;
}

// Surfaces silent key-upload failures: when this device holds a conversation
// secret but the server demands a fresh passkey/platform proof before it may
// share it, the user must be told — otherwise their other devices stay locked
// with no visible reason (30-day DM key-sharing proof window server-side).
type DMKeyHealthState = {
  proofRequired: boolean;
  setProofRequired: (proofRequired: boolean) => void;
  updatedConversations: Record<string, number>;
  markConversationKeysUpdated: (conversationId: string) => void;
  accountId: string | null;
  recentPasskeyApprovedDeviceId: string | null;
  reverifyForPasskeyApprovedDeviceId: string | null;
  reverifyForPasskeyApprovedConversationId: string | null;
  setAccountId: (accountId: string) => void;
  notePasskeyApprovedDevice: (deviceId: string) => void;
  markProofRequiredForTargets: (deviceIds: string[], conversationId: string) => void;
  clearProofRequiredForTargets: (deviceIds: string[], conversationId: string) => void;
};
export const useDMKeyHealthStore = create<DMKeyHealthState>((set) => ({
  proofRequired: false,
  setProofRequired: (proofRequired) => set({ proofRequired }),
  updatedConversations: {},
  markConversationKeysUpdated: (conversationId) => set((state) => ({
    updatedConversations: {
      ...state.updatedConversations,
      [conversationId]: (state.updatedConversations[conversationId] ?? 0) + 1,
    },
  })),
  accountId: null,
  recentPasskeyApprovedDeviceId: null,
  reverifyForPasskeyApprovedDeviceId: null,
  reverifyForPasskeyApprovedConversationId: null,
  setAccountId: (accountId) => set((state) => state.accountId === accountId ? state : {
    accountId,
    proofRequired: false,
    recentPasskeyApprovedDeviceId: null,
    reverifyForPasskeyApprovedDeviceId: null,
    reverifyForPasskeyApprovedConversationId: null,
    updatedConversations: {},
  }),
  notePasskeyApprovedDevice: (deviceId) => set({ recentPasskeyApprovedDeviceId: deviceId }),
  markProofRequiredForTargets: (deviceIds, conversationId) => set((state) => (
    state.recentPasskeyApprovedDeviceId && deviceIds.includes(state.recentPasskeyApprovedDeviceId)
      ? { reverifyForPasskeyApprovedDeviceId: state.recentPasskeyApprovedDeviceId,
        reverifyForPasskeyApprovedConversationId: conversationId }
      : state
  )),
  clearProofRequiredForTargets: (deviceIds, conversationId) => set((state) => (
    state.reverifyForPasskeyApprovedConversationId === conversationId
      && state.reverifyForPasskeyApprovedDeviceId && deviceIds.includes(state.reverifyForPasskeyApprovedDeviceId)
      ? { reverifyForPasskeyApprovedDeviceId: null, reverifyForPasskeyApprovedConversationId: null,
        recentPasskeyApprovedDeviceId: null }
      : state
  )),
}));

function isProofRequiredError(err: unknown): boolean {
  return Boolean((err as { response?: { data?: { proofRequired?: boolean } } })?.response?.data?.proofRequired);
}
async function deriveWrapKey(sharedSecret: Uint8Array, conversationId: string, keyVersion: number) {
  const material = await crypto.subtle.importKey('raw', sharedSecret as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new TextEncoder().encode(conversationId),
    info: new TextEncoder().encode(`catrealm:dm-wrap:v1:${keyVersion}`),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export type DMKeyManifest = {
  conversationId: string;
  attachmentEncryptionV1Enabled?: boolean;
  participantUserIds?: string[];
  activeKeyVersion: number | null;
  activeSuite?: 'v2' | 'v3' | null;
  activeProposalId?: string | null;
  upgradedAt: number | null;
  messageCount: number;
  devices: Array<{ id: string; userId: string; deviceName: string; platform: string; dmPublicKey: string | null; dmPqPublicKey?: string | null; notificationPublicKey: string | null; pushCapable: boolean; dmAttachmentE2eeV1?: boolean; dmTrustState: string; trustedAt?: number | null; trustedByDeviceId?: string | null; keyShareBlocked?: boolean; hasWrappedKeyVersions: number[] }>;
};

export function activeDMSuite(manifest: DMKeyManifest): 'v2' | 'v3' | null {
  // Old Central releases did not report a suite, but every active key they
  // created was V2. A new conversation requires an upgraded Central.
  return manifest.activeSuite ?? (manifest.activeKeyVersion == null ? null : 'v2');
}

function pinManifestFloor(manifest: DMKeyManifest) {
  const deviceId = getLocalDeviceId();
  const key = `catrealm.dm-crypto-floor.${deviceId}.${manifest.conversationId}`;
  const stored = localStorage.getItem(key);
  type DMFloor = { keyVersion: number; suite: 'v2' | 'v3' };
  let floor: DMFloor | null = null;
  if (stored) {
    try {
      floor = JSON.parse(stored) as DMFloor;
      if (!Number.isSafeInteger(floor?.keyVersion) || floor.keyVersion < 1 || !['v2', 'v3'].includes(floor.suite)) {
        throw new Error('Invalid DM encryption floor');
      }
    } catch { throw new Error('The DM encryption record is damaged on this device.'); }
  }
  const keyVersion = manifest.activeKeyVersion;
  const suite = activeDMSuite(manifest);
  if (suite === 'v3' && keyVersion != null && keyVersion > 1 && !manifest.activeProposalId) {
    throw new Error('A V3 DM key change is missing its two-user upgrade record.');
  }
  if (floor && (keyVersion == null || !suite || keyVersion < floor.keyVersion
    || (keyVersion === floor.keyVersion && suite !== floor.suite)
    || (floor.suite === 'v3' && suite !== 'v3')
    || (floor.suite === 'v2' && suite === 'v3' && !manifest.activeProposalId))) {
    throw new Error('The DM encryption version moved backward. Sending is blocked until the conversation is checked.');
  }
  if (keyVersion != null && suite && (!floor || keyVersion > floor.keyVersion)) {
    localStorage.setItem(key, JSON.stringify({ keyVersion, suite }));
  }
}

export type DMKeyRecoveryRequest = {
  id: string;
  conversationId: string;
  keyVersion: number;
  requesterUserId: string;
  requesterDeviceId: string;
  approverUserId: string;
  status: 'pending' | 'reviewing' | 'approved' | 'completed' | 'denied' | 'cancelled';
  mode?: 'key-copy' | 'survivor-trust';
  survivorProofReady?: boolean;
  requestedAt: number;
  reviewUntil: number | null;
  expiresAt: number;
};

export function canRequestPeerKeyRecovery(manifest: DMKeyManifest, userId: string, deviceId: string,
  keyVersion: number | null = manifest.activeKeyVersion): boolean {
  if (manifest.activeKeyVersion == null) return false;
  if (keyVersion == null || keyVersion < 1 || keyVersion > manifest.activeKeyVersion) return false;
  if (keyVersion < manifest.activeKeyVersion && (activeDMSuite(manifest) !== 'v3' || !manifest.activeProposalId)) return false;
  const suite = keyVersion === manifest.activeKeyVersion ? activeDMSuite(manifest) : 'v2';
  return manifest.devices.some((device) => device.id === deviceId && device.userId === userId && device.dmTrustState === 'trusted'
    && Boolean(device.dmPublicKey) && (suite !== 'v3' || Boolean(device.dmPqPublicKey))
    && !device.hasWrappedKeyVersions.includes(keyVersion))
    && manifest.devices.some((device) => device.userId !== userId && device.dmTrustState === 'trusted' && device.hasWrappedKeyVersions.includes(keyVersion));
}

// True when every device holding the active key is a hardened device whose
// passkey proof has lapsed — i.e. this conversation cannot unlock until one
// of them is re-trusted (or re-proves), no matter how long we wait.
export function areAllKeyHoldersBlocked(manifest: DMKeyManifest): boolean {
  if (manifest.activeKeyVersion == null) return false;
  const holders = manifest.devices.filter((device) => device.hasWrappedKeyVersions.includes(manifest.activeKeyVersion!));
  return holders.length > 0 && holders.every((device) => device.keyShareBlocked === true);
}

export function needsProofToShareDMKey(manifest: DMKeyManifest, deviceId: string): boolean {
  const keyVersion = manifest.activeKeyVersion;
  if (keyVersion == null) return false;
  const localDevice = manifest.devices.find((device) => device.id === deviceId);
  if (!localDevice?.keyShareBlocked || !localDevice.hasWrappedKeyVersions.includes(keyVersion)) return false;
  const suite = activeDMSuite(manifest);
  return manifest.devices.some((device) =>
    device.userId === localDevice.userId
    &&
    device.dmTrustState === 'trusted'
    && Boolean(device.dmPublicKey)
    && (suite !== 'v3' || Boolean(device.dmPqPublicKey))
    && !device.hasWrappedKeyVersions.includes(keyVersion)
  );
}

// Encryption state of a conversation from THIS device's point of view:
// - 'pending': no active V2 key yet (e.g. the
//   other participant hasn't set up a key-bearing device, so v2 can't activate).
// - 'synced': v2 is active and this device holds a wrapped key for it.
// - 'locked': v2 is active but this device has no key for it (needs approval /
//   a backfill from another device that holds the secret).
export type DMEncryptionState = 'pending' | 'synced' | 'locked';

export function deriveDMEncryptionState(manifest: DMKeyManifest, deviceId: string): DMEncryptionState {
  if (manifest.activeKeyVersion == null) return 'pending';
  const device = manifest.devices.find((entry) => entry.id === deviceId);
  if (device && device.hasWrappedKeyVersions.includes(manifest.activeKeyVersion)) return 'synced';
  return 'locked';
}

function isParticipantUnreadyError(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 409 && response?.data?.code === 'DM_V2_PARTICIPANT_UNREADY';
}

function isActivationConflictError(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 409 && response?.data?.code === 'DM_KEY_ALREADY_ACTIVE';
}

export async function getLocalConversationSecret(conversationId: string, keyVersion: number): Promise<string | null> {
  return getVaultConversationSecret(conversationId, keyVersion);
}
export async function createSurvivorTrustProof(request: DMKeyRecoveryRequest): Promise<string> {
  const secret = await getLocalConversationSecret(request.conversationId, request.keyVersion)
    ?? await loadConversationSecretForCurrentDevice(request.conversationId, request.keyVersion);
  if (!secret) throw new Error('This device cannot read the DM key needed to verify the other device.');
  const raw = base64ToBytes(secret);
  if (raw.length !== 32) throw new Error('This device has an invalid local DM key.');
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const message = new TextEncoder().encode(`catrealm:dm-survivor-trust:v1:${request.id}:${request.conversationId}:${request.keyVersion}:${request.requesterUserId}:${request.requesterDeviceId}`);
  return bytesToBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, message)));
}
async function saveLocalConversationSecret(conversationId: string, keyVersion: number, secret: string) {
  await saveVaultConversationSecret(conversationId, keyVersion, secret);
}

async function wrapSecretForDevice(secretBase64: string, recipientPublicKeyBase64: string, conversationId: string, keyVersion: number) {
  const ephemeralPrivateKey = x25519.utils.randomSecretKey();
  const ephemeralPublicKey = x25519.getPublicKey(ephemeralPrivateKey);
  const shared = x25519.getSharedSecret(ephemeralPrivateKey, base64ToBytes(recipientPublicKeyBase64));
  const key = await deriveWrapKey(shared, conversationId, keyVersion);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, base64ToBytes(secretBase64) as BufferSource);
  return JSON.stringify({ v: 1, epk: bytesToBase64(ephemeralPublicKey), iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) });
}

async function wrapSecretForTarget(secret: string, device: DMKeyManifest['devices'][number],
  conversationId: string, keyVersion: number, suite: 'v2' | 'v3') {
  if (!device.dmPublicKey) throw new Error('The recipient device has no DM public key.');
  if (suite === 'v3') {
    if (!device.dmPqPublicKey) throw new Error('The recipient device must update for V3 DMs.');
    return wrapDMSecretV3(secret, device.dmPublicKey, device.dmPqPublicKey, conversationId, keyVersion, device.id);
  }
  return wrapSecretForDevice(secret, device.dmPublicKey, conversationId, keyVersion);
}

async function unwrapSecret(wrapped: string, conversationId: string, keyVersion: number) {
  const payload = JSON.parse(wrapped) as { v: number; epk: string; iv: string; ciphertext: string };
  if (payload.v === 3) return unwrapDMSecretV3(wrapped, conversationId, keyVersion);
  if (payload.v !== 1) throw new Error('Unsupported wrapped DM key version');
  const shared = x25519.getSharedSecret(requireExistingLocalDmPrivateKey(), base64ToBytes(payload.epk));
  const key = await deriveWrapKey(shared, conversationId, keyVersion);
  const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(payload.iv) as BufferSource }, key, base64ToBytes(payload.ciphertext) as BufferSource);
  return bytesToBase64(new Uint8Array(opened));
}

export async function fetchDMKeyManifest(conversationId: string) {
  const res = await createAuthenticatedApi().get<DMKeyManifest>(`/api/dms/conversations/${conversationId}/key-manifest`);
  pinManifestFloor(res.data);
  const deviceId = getLocalDeviceId();
  const localDevice = res.data.devices.find((device) => device.id === deviceId);
  logDMKeyDebug('Manifest received', {
    conversationId,
    deviceId,
    activeKeyVersion: res.data.activeKeyVersion,
    localTrustState: localDevice?.dmTrustState ?? 'missing',
    localHasPublicKey: Boolean(localDevice?.dmPublicKey),
    localWrappedKeyVersions: localDevice?.hasWrappedKeyVersions ?? [],
    deviceCount: res.data.devices.length,
  });
  return res.data;
}

export async function ensureNewConversationSecret(conversationId: string): Promise<{ secret: string; keyVersion: number } | null> {
  const manifest = await fetchDMKeyManifest(conversationId);
  if (manifest.activeKeyVersion != null) return null;
  const suite = canInitiateDMV3() ? 'v3' : 'v2';
  if (suite === 'v3' && manifest.activeSuite === undefined) throw new Error('Central must be updated before this DM can start with V3 encryption.');
  const targets = manifest.devices.filter((device) => device.dmTrustState === 'trusted' && device.dmPublicKey
    && (suite === 'v2' || device.dmPqPublicKey));
  if (targets.length === 0) return null;
  // Gate activation on the authoritative participant list. Every participant
  // must have at least one trusted, key-bearing device, otherwise a participant
  // who hasn't set up a device yet would be permanently locked out. Until both
  // sides are ready, return null so new sends remain blocked until key setup completes. (Fall back to the
  // device-derived set for older servers that don't send participantUserIds.)
  const participantUserIds = manifest.participantUserIds ?? [...new Set(manifest.devices.map((device) => device.userId))];
  const readyUserIds = new Set(targets.map((device) => device.userId));
  if (!participantUserIds.every((userId) => readyUserIds.has(userId))) return null;
  if (!targets.some((device) => device.id === getLocalDeviceId())) return null;
  const secretBytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = bytesToBase64(secretBytes);
  const keyVersion = 1;
  const wrappedKeys = await Promise.all(targets.map(async (device) => ({
    deviceId: device.id,
    wrappedConversationSecret: await wrapSecretForTarget(secret, device, conversationId, keyVersion, suite),
  })));
  try {
    await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/keys`, {
      sourceDeviceId: getLocalDeviceId(),
      keyVersion,
      suite,
      wrappedKeys,
    });
  } catch (err) {
    // Server rejected activation because a participant isn't key-ready yet —
    // Return pending; new sends must wait for secure key setup.
    if (isParticipantUnreadyError(err)) return null;
    if (isActivationConflictError(err)) {
      // Another device activated v2 first. A cached key may predate a Central
      // rollback, so fetch this device's envelope for the active version.
      // A conflicting vault record must fail closed instead of sending with it.
      const active = await fetchDMKeyManifest(conversationId);
      if (active.activeKeyVersion == null) throw err;
      const winner = await fetchWrappedConversationSecretForCurrentDevice(conversationId, active.activeKeyVersion,
        activeDMSuite(active) ?? 'v2');
      if (!winner) throw new Error('No DM key available for this device');
      useDMKeyHealthStore.getState().markConversationKeysUpdated(conversationId);
      return { secret: winner, keyVersion: active.activeKeyVersion };
    }
    throw err;
  }
  await saveLocalConversationSecret(conversationId, keyVersion, secret);
  useDMKeyHealthStore.getState().markConversationKeysUpdated(conversationId);
  return { secret, keyVersion };
}

export async function loadConversationSecretForCurrentDevice(conversationId: string, keyVersion: number): Promise<string | null> {
  const existing = await getLocalConversationSecret(conversationId, keyVersion);
  if (existing) {
    return existing;
  }
  const manifest = await fetchDMKeyManifest(conversationId);
  const expectedSuite = keyVersion === manifest.activeKeyVersion ? activeDMSuite(manifest)
    : keyVersion < (manifest.activeKeyVersion ?? 0) && manifest.activeProposalId ? 'v2' : null;
  if (!expectedSuite) return null;
  return fetchWrappedConversationSecretForCurrentDevice(conversationId, keyVersion, expectedSuite);
}

async function fetchWrappedConversationSecretForCurrentDevice(conversationId: string, keyVersion: number,
  expectedSuite: 'v2' | 'v3'): Promise<string | null> {
  const secret = await unwrapServerConversationSecretForCurrentDevice(conversationId, keyVersion, expectedSuite);
  if (!secret) return null;
  await saveLocalConversationSecret(conversationId, keyVersion, secret);
  logDMKeyDebug('Conversation key unwrapped and cached', { conversationId, keyVersion, deviceId: getLocalDeviceId() });
  void syncTrustedDeviceKeysForConversation(conversationId, keyVersion, secret).catch((error) => {
    logDMKeyError('Trusted-device key sync failed', error, { conversationId, keyVersion });
  });
  return secret;
}

// Used to verify an old local key against Central's active envelope. Never
// consult or mutate the vault, and never upload a key from this read-only path.
export async function fetchActiveConversationSecretForCurrentDevice(conversationId: string, keyVersion: number): Promise<string | null> {
  const manifest = await fetchDMKeyManifest(conversationId);
  if (manifest.activeKeyVersion !== keyVersion) return null;
  return unwrapServerConversationSecretForCurrentDevice(conversationId, keyVersion, activeDMSuite(manifest) ?? undefined);
}

async function unwrapServerConversationSecretForCurrentDevice(conversationId: string, keyVersion: number,
  expectedSuite?: 'v2' | 'v3'): Promise<string | null> {
  const deviceId = getLocalDeviceId();
  logDMKeyDebug('Requesting wrapped conversation key', { conversationId, keyVersion, deviceId });
  let res;
  try {
    res = await createAuthenticatedApi().get<{ keys: Array<{ keyVersion: number; wrappedConversationSecret: string }> }>(
      `/api/dms/conversations/${conversationId}/keys/me`,
      { params: { deviceId } },
    );
  } catch (error) {
    logDMKeyError('Wrapped conversation key request failed', error, { conversationId, keyVersion, deviceId });
    throw error;
  }
  logDMKeyDebug('Wrapped conversation key response received', {
    conversationId,
    keyVersion,
    deviceId,
    returnedKeyVersions: res.data.keys.map((entry) => entry.keyVersion),
  });
  const wrapped = res.data.keys.find((entry) => entry.keyVersion === keyVersion);
  if (!wrapped) {
    logDMKeyDebug('No wrapped key exists for this device', { conversationId, keyVersion, deviceId }, 'warn');
    return null;
  }
  if (expectedSuite) {
    let envelopeVersion: number;
    try { envelopeVersion = (JSON.parse(wrapped.wrappedConversationSecret) as { v?: number }).v ?? 0; }
    catch { throw new Error('Invalid DM key envelope'); }
    if (envelopeVersion !== (expectedSuite === 'v3' ? 3 : 1)) {
      throw new Error(`The ${expectedSuite.toUpperCase()} DM key has an incompatible envelope. This device cannot use that key.`);
    }
  }
  let secret;
  try {
    secret = await unwrapSecret(wrapped.wrappedConversationSecret, conversationId, keyVersion);
  } catch (error) {
    logDMKeyError('Failed to unwrap conversation key', error, { conversationId, keyVersion, deviceId });
    throw error;
  }
  return secret;
}

async function assertMatchesActiveServerEnvelope(conversationId: string, keyVersion: number, secret: string,
  expectedSuite?: 'v2' | 'v3'): Promise<void> {
  const active = await unwrapServerConversationSecretForCurrentDevice(conversationId, keyVersion, expectedSuite);
  if (!active || active !== secret) {
    throw new Error('This device has a different DM key than Central. Recover the active key before sending or sharing it.');
  }
}

async function backfillMissingTrustedDeviceKeys(manifest: DMKeyManifest, secret: string) {
  if (manifest.activeKeyVersion == null) return;
  const suite = activeDMSuite(manifest);
  if (!suite) throw new Error('Unknown DM encryption suite');
  const health = useDMKeyHealthStore.getState();
  const sourceUserId = manifest.devices.find((device) => device.id === getLocalDeviceId())?.userId;
  const pendingDeviceId = health.reverifyForPasskeyApprovedDeviceId;
  if (sourceUserId && health.accountId === sourceUserId && pendingDeviceId
    && health.reverifyForPasskeyApprovedConversationId === manifest.conversationId
    && manifest.devices.some((device) => device.id === pendingDeviceId && device.userId === sourceUserId
      && device.hasWrappedKeyVersions.includes(manifest.activeKeyVersion!))) {
    health.clearProofRequiredForTargets([pendingDeviceId], manifest.conversationId);
  }
  const missing = manifest.devices.filter((device) =>
    device.dmTrustState === 'trusted'
    && device.dmPublicKey
    && (suite !== 'v3' || device.dmPqPublicKey)
    && !device.hasWrappedKeyVersions.includes(manifest.activeKeyVersion!)
    && device.userId === manifest.devices.find((source) => source.id === getLocalDeviceId())?.userId
  );
  if (missing.length === 0) {
    logDMKeyDebug('No trusted devices need key backfill', {
      conversationId: manifest.conversationId,
      keyVersion: manifest.activeKeyVersion,
    });
    return;
  }
  // A restored Central database can reuse a key version with a different
  // secret. Never distribute a cached key until this device's active envelope
  // confirms it is the one Central currently serves.
  await assertMatchesActiveServerEnvelope(manifest.conversationId, manifest.activeKeyVersion, secret, suite);
  const sourceDevice = manifest.devices.find((device) => device.id === getLocalDeviceId());
  const recentlySelfApproved = missing.find((device) =>
    device.userId === sourceDevice?.userId
    && device.trustedByDeviceId === device.id
    && typeof device.trustedAt === 'number'
    && Date.now() - device.trustedAt * 1000 <= RECENT_DEVICE_TRUST_MS
  );
  if (recentlySelfApproved) {
    useDMKeyHealthStore.getState().notePasskeyApprovedDevice(recentlySelfApproved.id);
  }
  logDMKeyDebug('Preparing trusted-device key backfill', {
    conversationId: manifest.conversationId,
    keyVersion: manifest.activeKeyVersion,
    sourceDeviceId: getLocalDeviceId(),
    targetDeviceIds: missing.map((device) => device.id),
  });
  const wrappedKeys = await Promise.all(missing.map(async (device) => ({
    deviceId: device.id,
    wrappedConversationSecret: await wrapSecretForTarget(secret, device, manifest.conversationId, manifest.activeKeyVersion!, suite),
  })));
  try {
    await createAuthenticatedApi().post(`/api/dms/conversations/${manifest.conversationId}/keys`, {
      sourceDeviceId: getLocalDeviceId(),
      keyVersion: manifest.activeKeyVersion,
      suite,
      wrappedKeys,
    });
    logDMKeyDebug('Trusted-device key backfill uploaded', {
      conversationId: manifest.conversationId,
      keyVersion: manifest.activeKeyVersion,
      targetDeviceIds: missing.map((device) => device.id),
    });
    useDMKeyHealthStore.getState().setProofRequired(false);
    useDMKeyHealthStore.getState().clearProofRequiredForTargets(missing.map((device) => device.id), manifest.conversationId);
  } catch (error) {
    if (isProofRequiredError(error)) {
      useDMKeyHealthStore.getState().setProofRequired(true);
      useDMKeyHealthStore.getState().markProofRequiredForTargets(missing.map((device) => device.id), manifest.conversationId);
    }
    logDMKeyError('Trusted-device key backfill upload failed', error, {
      conversationId: manifest.conversationId,
      keyVersion: manifest.activeKeyVersion,
      sourceDeviceId: getLocalDeviceId(),
      targetDeviceIds: missing.map((device) => device.id),
    });
    throw error;
  }
}

async function backfillHistoricalV2Keys(manifest: DMKeyManifest) {
  if (activeDMSuite(manifest) !== 'v3' || manifest.activeKeyVersion == null || !manifest.activeProposalId) return;
  const source = manifest.devices.find((device) => device.id === getLocalDeviceId());
  if (!source || source.dmTrustState !== 'trusted') return;
  for (const keyVersion of source.hasWrappedKeyVersions.filter((version) => version < manifest.activeKeyVersion!)) {
    const missing = manifest.devices.filter((device) => device.userId === source.userId
      && device.dmTrustState === 'trusted' && device.dmPublicKey
      && !device.hasWrappedKeyVersions.includes(keyVersion));
    if (!missing.length) continue;
    const secret = await unwrapServerConversationSecretForCurrentDevice(manifest.conversationId, keyVersion, 'v2');
    if (!secret) continue;
    const cached = await getLocalConversationSecret(manifest.conversationId, keyVersion);
    if (cached && cached !== secret) throw new Error('A historical DM key differs from the server envelope.');
    const wrappedKeys = await Promise.all(missing.map(async (device) => ({
      deviceId: device.id,
      wrappedConversationSecret: await wrapSecretForTarget(secret, device, manifest.conversationId, keyVersion, 'v2'),
    })));
    await createAuthenticatedApi().post(`/api/dms/conversations/${manifest.conversationId}/keys`, {
      sourceDeviceId: source.id, keyVersion, suite: 'v2', wrappedKeys,
    });
  }
}

export async function syncTrustedDeviceKeysForConversation(conversationId: string, keyVersion: number, secret: string) {
  const manifest = await fetchDMKeyManifest(conversationId);
  if (manifest.activeKeyVersion === keyVersion) await backfillMissingTrustedDeviceKeys(manifest, secret);
  await backfillHistoricalV2Keys(manifest);
}

export async function shareDMKeyForRecovery(request: DMKeyRecoveryRequest) {
  const manifest = await fetchDMKeyManifest(request.conversationId);
  if (manifest.activeKeyVersion == null || request.keyVersion > manifest.activeKeyVersion
    || request.keyVersion < 1 || (request.keyVersion < manifest.activeKeyVersion
      && (activeDMSuite(manifest) !== 'v3' || !manifest.activeProposalId))) {
    throw new Error('The DM key changed. Ask for recovery again.');
  }
  const suite = request.keyVersion === manifest.activeKeyVersion ? activeDMSuite(manifest) : 'v2';
  if (!suite) throw new Error('Unknown DM encryption suite');
  const target = manifest.devices.find((device) => device.id === request.requesterDeviceId && device.userId === request.requesterUserId
    && device.dmTrustState === 'trusted' && device.dmPublicKey
    && (suite !== 'v3' || device.dmPqPublicKey));
  const source = manifest.devices.find((device) => device.id === getLocalDeviceId() && device.userId === request.approverUserId
    && device.hasWrappedKeyVersions.includes(request.keyVersion));
  if (!target || !source) throw new Error('This device cannot share the requested DM key.');
  const secret = await loadConversationSecretForCurrentDevice(request.conversationId, request.keyVersion);
  if (!secret) throw new Error('This device does not have the DM key.');
  await assertMatchesActiveServerEnvelope(request.conversationId, request.keyVersion, secret, suite);
  const wrappedConversationSecret = await wrapSecretForTarget(secret, target, request.conversationId, request.keyVersion, suite);
  await createAuthenticatedApi().post(`/api/dms/conversations/${request.conversationId}/keys`, {
    sourceDeviceId: source.id,
    keyVersion: request.keyVersion,
    suite,
    recoveryRequestId: request.id,
    wrappedKeys: [{ deviceId: target.id, wrappedConversationSecret }],
  });
  useDMKeyHealthStore.getState().markConversationKeysUpdated(request.conversationId);
}

export async function syncKnownConversationKeys(requiredConversationId?: string) {
  const syncConversation = async (conversationId: string, required: boolean) => {
    const manifest = await fetchDMKeyManifest(conversationId);
    if (manifest.activeKeyVersion == null) return;
    const secret = await getLocalConversationSecret(conversationId, manifest.activeKeyVersion);
    if (!secret) {
      if (required) throw new Error('This device does not have the active DM key to share.');
      return;
    }
    await backfillMissingTrustedDeviceKeys(manifest, secret);
    // Fresh proof is for sharing the active key in the open DM. Historical V2
    // backfill can be retried in the background without failing this action.
    if (!required) await backfillHistoricalV2Keys(manifest);
  };
  if (requiredConversationId) {
    await syncConversation(requiredConversationId, true);
    return;
  }
  const conversations = await getAllConversations();
  logDMKeyDebug('Scanning known conversations for key backfill', { conversationCount: conversations.length });
  await Promise.allSettled(conversations.map((conversation) => syncConversation(conversation.id, false)));
}

// Full self-healing pass over every known conversation: pull this device's
// wrapped key from the server if it isn't cached locally (which also backfills
// other trusted devices), and report conversations this device still can't
// unlock so the caller can ask peers for a backfill.
export async function reconcileConversationKeys(onMissingKey?: (conversationId: string) => void) {
  const conversations = await getAllConversations();
  logDMKeyDebug('Reconciling conversation keys', { conversationCount: conversations.length });
  // Sequential on purpose: every call here counts against the shared per-user
  // DM rate limit, and message loading must win that budget.
  for (const conversation of conversations) {
    try {
      const manifest = await fetchDMKeyManifest(conversation.id);
      if (manifest.activeKeyVersion == null) continue;
      const hadLocalSecret = Boolean(await getLocalConversationSecret(conversation.id, manifest.activeKeyVersion));
      const secret = await loadConversationSecretForCurrentDevice(conversation.id, manifest.activeKeyVersion).catch(() => null);
      if (!secret) onMissingKey?.(conversation.id);
      else if (hadLocalSecret) await syncTrustedDeviceKeysForConversation(conversation.id, manifest.activeKeyVersion, secret);
      else await backfillHistoricalV2Keys(manifest);
    } catch (error) {
      logDMKeyError('Key reconciliation failed for conversation', error, { conversationId: conversation.id });
    }
  }
}

function currentDMAccount() {
  const user = useAuthStore.getState().user;
  if (user?.accountType !== 'central') throw new Error('Sign in to Central before upgrading this DM.');
  return { userId: user.id, deviceId: getLocalDeviceId() };
}

function assertDMAccount(expected: { userId: string; deviceId: string }) {
  const now = currentDMAccount();
  if (now.userId !== expected.userId || now.deviceId !== expected.deviceId) {
    throw new Error('Account or device changed during the V3 upgrade.');
  }
}

async function fetchV3Proposal(conversationId: string): Promise<DMV3UpgradeProposal | null> {
  const response = await createAuthenticatedApi().get<{ proposal: DMV3UpgradeProposal | null }>(
    `/api/dms/conversations/${conversationId}/v3-upgrade`);
  return response.data.proposal;
}

async function verifyV3Proposal(conversationId: string, manifest: DMKeyManifest,
  proposal: DMV3UpgradeProposal, oldSecret: string, requireCurrentRoster: boolean): Promise<string | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(proposal.proposalId)
    || !manifest.participantUserIds?.includes(proposal.proposerUserId)
    || !Number.isSafeInteger(proposal.sourceKeyVersion)
    || proposal.targetKeyVersion !== proposal.sourceKeyVersion + 1) {
    throw new Error('The V3 upgrade proposal is invalid.');
  }
  if (requireCurrentRoster && proposal.rosterHash !== await hashDMV3Roster(manifest)) {
    throw new Error('The trusted device list changed. Start a new V3 upgrade proposal.');
  }
  if (proposal.envelopesHash !== await hashDMV3Envelopes(proposal.wrappedKeys)) {
    throw new Error('The V3 key envelopes changed.');
  }
  const deviceIds = proposal.wrappedKeys.map((entry) => entry.deviceId);
  if (new Set(deviceIds).size !== deviceIds.length) throw new Error('Duplicate V3 key envelopes');
  if (requireCurrentRoster) {
    const trusted = manifest.devices.filter((device) => device.dmTrustState === 'trusted'
      && device.dmPublicKey && device.dmPqPublicKey).map((device) => device.id);
    if (trusted.length !== deviceIds.length || trusted.some((id) => !deviceIds.includes(id))) {
      throw new Error('V3 key envelopes do not cover every V3-ready device.');
    }
  }
  if (!await verifyDMV3Mac(oldSecret, dmV3ProposalTranscript(conversationId, proposal), proposal.proposalMac)) {
    throw new Error('The V3 upgrade was not authenticated by the existing DM key.');
  }
  const ownEnvelope = proposal.wrappedKeys.find((entry) => entry.deviceId === getLocalDeviceId());
  if (!ownEnvelope && requireCurrentRoster) throw new Error('This device has no V3 key envelope.');
  if (!ownEnvelope) return null;
  const secret = await unwrapDMSecretV3(ownEnvelope.wrappedConversationSecret, conversationId, proposal.targetKeyVersion);
  if (await commitDMV3Secret(secret) !== proposal.keyCommitment) {
    throw new Error('The V3 key commitment does not match this device.');
  }
  return secret;
}

export async function getDMV3UpgradeStatus(conversationId: string): Promise<{
  manifest: DMKeyManifest; proposal: DMV3UpgradeProposal | null; canAccept: boolean;
  verificationPending: boolean; error: string | null;
}> {
  const manifest = await fetchDMKeyManifest(conversationId);
  if (activeDMSuite(manifest) === 'v3') {
    try {
      await verifyCommittedDMV3Upgrade(manifest);
      return { manifest, proposal: null, canAccept: false,
        verificationPending: Boolean(localStorage.getItem(`catrealm.dm-v3-verification-pending.${getLocalDeviceId()}.${conversationId}`)),
        error: null };
    } catch (error) {
      return { manifest, proposal: null, canAccept: false, verificationPending: false,
        error: error instanceof Error ? error.message : 'V3 handshake verification failed.' };
    }
  }
  if (activeDMSuite(manifest) !== 'v2' || manifest.activeKeyVersion == null) {
    return { manifest, proposal: null, canAccept: false, verificationPending: false, error: null };
  }
  const proposal = await fetchV3Proposal(conversationId);
  if (!proposal || proposal.status !== 'pending') return { manifest, proposal: null, canAccept: false, verificationPending: false, error: null };
  try {
    if (proposal.sourceKeyVersion !== manifest.activeKeyVersion) throw new Error('The V2 DM key changed.');
    const account = currentDMAccount();
    const oldSecret = await loadConversationSecretForCurrentDevice(conversationId, proposal.sourceKeyVersion);
    if (!oldSecret) throw new Error('This device needs its V2 DM key before it can approve the upgrade.');
    await verifyV3Proposal(conversationId, manifest, proposal, oldSecret, true);
    assertDMAccount(account);
    return { manifest, proposal, canAccept: proposal.proposerUserId !== account.userId, verificationPending: false, error: null };
  } catch (error) {
    return { manifest, proposal, canAccept: false, verificationPending: false,
      error: error instanceof Error ? error.message : 'V3 proposal could not be verified.' };
  }
}

export async function proposeDMV3Upgrade(conversationId: string): Promise<void> {
  if (!canInitiateDMV3()) throw new Error('V3 upgrades are unavailable in this build.');
  const account = currentDMAccount();
  const manifest = await fetchDMKeyManifest(conversationId);
  if (activeDMSuite(manifest) !== 'v2' || manifest.activeKeyVersion == null) {
    throw new Error('Only V2 DMs can start a V3 upgrade.');
  }
  const targets = manifest.devices.filter((device) => device.dmTrustState === 'trusted'
    && device.dmPublicKey && device.dmPqPublicKey);
  if (!targets.length || targets.length > 32) throw new Error('Both participants need a trusted V3-ready device.');
  const participants = manifest.participantUserIds ?? [...new Set(targets.map((device) => device.userId))];
  if (!participants.every((userId) => targets.some((device) => device.userId === userId))) {
    throw new Error('Both participants need a trusted V3 device.');
  }
  const oldSecret = await loadConversationSecretForCurrentDevice(conversationId, manifest.activeKeyVersion);
  if (!oldSecret) throw new Error('This device needs the V2 DM key before upgrading.');
  const freshSecret = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
  const targetKeyVersion = manifest.activeKeyVersion + 1;
  const wrappedKeys: WrappedKeyEntry[] = await Promise.all(targets.map(async (device) => ({
    deviceId: device.id,
    wrappedConversationSecret: await wrapDMSecretV3(freshSecret, device.dmPublicKey!, device.dmPqPublicKey!,
      conversationId, targetKeyVersion, device.id),
  })));
  const proposal = {
    proposalId: crypto.randomUUID().toLowerCase(),
    proposerUserId: account.userId,
    sourceKeyVersion: manifest.activeKeyVersion,
    targetKeyVersion,
    rosterHash: await hashDMV3Roster(manifest),
    keyCommitment: await commitDMV3Secret(freshSecret),
    envelopesHash: await hashDMV3Envelopes(wrappedKeys),
    wrappedKeys,
  };
  const proposalMac = await signDMV3Mac(oldSecret, dmV3ProposalTranscript(conversationId, proposal));
  assertDMAccount(account);
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade`, {
    ...proposal, proposalMac, sourceDeviceId: account.deviceId,
  });
}

export async function acceptDMV3Upgrade(conversationId: string, proposalId: string): Promise<void> {
  if (!canInitiateDMV3()) throw new Error('V3 upgrades are unavailable in this build.');
  const account = currentDMAccount();
  const manifest = await fetchDMKeyManifest(conversationId);
  if (activeDMSuite(manifest) !== 'v2' || manifest.activeKeyVersion == null) throw new Error('This DM is no longer V2.');
  const proposal = await fetchV3Proposal(conversationId);
  if (!proposal || proposal.status !== 'pending' || proposal.proposalId !== proposalId
    || proposal.proposerUserId === account.userId || proposal.sourceKeyVersion !== manifest.activeKeyVersion) {
    throw new Error('The V3 proposal is no longer available for approval.');
  }
  const oldSecret = await loadConversationSecretForCurrentDevice(conversationId, proposal.sourceKeyVersion);
  if (!oldSecret) throw new Error('This device needs the V2 DM key before approving V3.');
  const newSecret = await verifyV3Proposal(conversationId, manifest, proposal, oldSecret, true);
  if (!newSecret) throw new Error('This device has no V3 DM key.');
  const acceptanceMac = await signDMV3Mac(oldSecret, dmV3AcceptanceTranscript(conversationId, proposal, account.userId));
  assertDMAccount(account);
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade/${proposalId}/accept`, {
    sourceDeviceId: account.deviceId, acceptanceMac,
  });
  const committed = await fetchDMKeyManifest(conversationId);
  if (activeDMSuite(committed) !== 'v3' || committed.activeKeyVersion !== proposal.targetKeyVersion
    || committed.activeProposalId !== proposalId) throw new Error('The V3 upgrade did not commit.');
  assertDMAccount(account);
  await verifyCommittedDMV3Upgrade(committed);
  const verifiedSecret = await getLocalConversationSecret(conversationId, proposal.targetKeyVersion);
  if (verifiedSecret !== newSecret) throw new Error('The committed V3 DM key differs from the accepted proposal.');
  useDMKeyHealthStore.getState().markConversationKeysUpdated(conversationId);
}

export async function cancelDMV3Upgrade(conversationId: string, proposalId: string): Promise<void> {
  const account = currentDMAccount();
  await createAuthenticatedApi().post(`/api/dms/conversations/${conversationId}/v3-upgrade/${proposalId}/cancel`, {
    sourceDeviceId: account.deviceId,
  });
}

async function verifyCommittedDMV3Upgrade(manifest: DMKeyManifest): Promise<void> {
  if (activeDMSuite(manifest) !== 'v3' || !manifest.activeProposalId || manifest.activeKeyVersion == null) return;
  const account = currentDMAccount();
  const verifiedKey = `catrealm.dm-v3-verified.${account.deviceId}.${manifest.conversationId}`;
  if (localStorage.getItem(verifiedKey)?.startsWith(`${manifest.activeProposalId}:${manifest.activeKeyVersion}:`)) return;
  const proposal = await fetchV3Proposal(manifest.conversationId);
  if (!proposal || proposal.status !== 'committed' || proposal.proposalId !== manifest.activeProposalId
    || proposal.targetKeyVersion !== manifest.activeKeyVersion || !proposal.acceptorUserId || !proposal.acceptanceMac
    || proposal.acceptorUserId === proposal.proposerUserId
    || !manifest.participantUserIds?.includes(proposal.acceptorUserId)
    || !manifest.participantUserIds.includes(proposal.proposerUserId)
    || proposal.targetKeyVersion !== proposal.sourceKeyVersion + 1
    || proposal.envelopesHash !== await hashDMV3Envelopes(proposal.wrappedKeys)) {
    throw new Error('The committed V3 handshake could not be verified.');
  }
  const oldSecret = await loadConversationSecretForCurrentDevice(manifest.conversationId, proposal.sourceKeyVersion);
  let newSecret = oldSecret
    ? await verifyV3Proposal(manifest.conversationId, manifest, proposal, oldSecret, false)
    : null;
  if (oldSecret && !await verifyDMV3Mac(oldSecret,
    dmV3AcceptanceTranscript(manifest.conversationId, proposal, proposal.acceptorUserId), proposal.acceptanceMac)) {
    throw new Error('The V3 acceptance could not be authenticated with the V2 DM key.');
  }
  if (!newSecret) {
    const ownEnvelope = proposal.wrappedKeys.find((entry) => entry.deviceId === account.deviceId);
    newSecret = ownEnvelope
      ? await unwrapDMSecretV3(ownEnvelope.wrappedConversationSecret, manifest.conversationId, proposal.targetKeyVersion)
      : await unwrapServerConversationSecretForCurrentDevice(manifest.conversationId, proposal.targetKeyVersion, 'v3');
    if (!newSecret || await commitDMV3Secret(newSecret) !== proposal.keyCommitment) {
      throw new Error('This device received a different V3 DM key.');
    }
  }
  assertDMAccount(account);
  const pendingKey = `catrealm.dm-v3-verification-pending.${account.deviceId}.${manifest.conversationId}`;
  if (!oldSecret) {
    const pinned = `${proposal.proposalId}:${proposal.targetKeyVersion}:${proposal.envelopesHash}:${proposal.keyCommitment}`;
    const existing = localStorage.getItem(pendingKey);
    if (existing && existing !== pinned) throw new Error('The V3 handshake changed before verification.');
    await saveLocalConversationSecret(manifest.conversationId, proposal.targetKeyVersion, newSecret);
    localStorage.setItem(pendingKey, pinned);
    return;
  }
  await saveLocalConversationSecret(manifest.conversationId, proposal.targetKeyVersion, newSecret);
  localStorage.removeItem(pendingKey);
  localStorage.setItem(verifiedKey,
    `${proposal.proposalId}:${proposal.targetKeyVersion}:${proposal.envelopesHash}:${proposal.keyCommitment}:${proposal.acceptanceMac}`);
}

export async function getConversationSecretForSend(conversationId: string): Promise<{ secret: string; keyVersion: number } | null> {
  const manifest = await fetchDMKeyManifest(conversationId);
  if (manifest.activeKeyVersion != null) {
    await verifyCommittedDMV3Upgrade(manifest);
    const secret = await unwrapServerConversationSecretForCurrentDevice(conversationId, manifest.activeKeyVersion,
      activeDMSuite(manifest) ?? undefined);
    if (!secret) throw new Error('No DM key available for this device');
    const cached = await getLocalConversationSecret(conversationId, manifest.activeKeyVersion);
    if (cached && cached !== secret) {
      throw new Error('This device has a different DM key than Central. Recover the active key before sending.');
    }
    if (!cached) await saveLocalConversationSecret(conversationId, manifest.activeKeyVersion, secret);
    await backfillMissingTrustedDeviceKeys(manifest, secret).catch(() => {});
    useDMKeyHealthStore.getState().markConversationKeysUpdated(conversationId);
    return { secret, keyVersion: manifest.activeKeyVersion };
  }
  return ensureNewConversationSecret(conversationId);
}
