import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { getVaultConversationSecret } from '../../../lib/dmKeyVault';

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  getAllConversations: vi.fn(),
  getPrivateKey: vi.fn(),
}));

vi.mock('../../../lib/authApi', () => ({ createAuthenticatedApi: () => ({ get: mock.get, post: mock.post }) }));
vi.mock('../../../lib/deviceIdentity', () => ({
  getLocalDeviceId: () => 'device-1',
  getLocalDmPrivateKey: () => mock.getPrivateKey(),
  requireExistingLocalDmPrivateKey: () => mock.getPrivateKey(),
}));
vi.mock('../../persistence/dmStorage', () => ({ getAllConversations: mock.getAllConversations }));
vi.mock('../../../lib/dmKeyVault', () => ({
  getVaultConversationSecret: vi.fn().mockResolvedValue('cached-secret'),
  saveVaultConversationSecret: vi.fn(),
}));

import { canInitiateDMV3, canRequestPeerKeyRecovery, ensureNewConversationSecret, fetchDMKeyManifest, getConversationSecretForSend, loadConversationSecretForCurrentDevice, needsProofToShareDMKey, reconcileConversationKeys, shareDMKeyForRecovery, syncKnownConversationKeys, syncTrustedDeviceKeysForConversation, useDMKeyHealthStore, type DMKeyManifest } from '../dmKeyStore';

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

async function wrapForDevice(secret: string, devicePublicKey: Uint8Array) {
  const ephemeral = x25519.utils.randomSecretKey();
  const shared = x25519.getSharedSecret(ephemeral, devicePublicKey);
  const material = await crypto.subtle.importKey('raw', shared as BufferSource, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('conversation'),
    info: new TextEncoder().encode('catrealm:dm-wrap:v1:1'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key,
    Uint8Array.from(atob(secret), (char) => char.charCodeAt(0)) as BufferSource);
  return JSON.stringify({ v: 1, epk: b64(x25519.getPublicKey(ephemeral)), iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  vi.mocked(getVaultConversationSecret).mockResolvedValue('cached-secret');
  mock.getAllConversations.mockResolvedValue([{ id: 'conversation' }]);
  mock.get.mockResolvedValue({ data: {
    conversationId: 'conversation',
    activeKeyVersion: 1,
    devices: [{ id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [1] }],
  } });
  useDMKeyHealthStore.getState().setAccountId('alice');
  useDMKeyHealthStore.setState({
    recentPasskeyApprovedDeviceId: null,
    reverifyForPasskeyApprovedDeviceId: null,
    reverifyForPasskeyApprovedConversationId: null,
    proofRequired: false,
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('cached DM key reads', () => {
  it('does not fetch a manifest for every decrypted message, while reconciliation still checks peers', async () => {
    for (let index = 0; index < 50; index++) {
      await expect(loadConversationSecretForCurrentDevice('conversation', 1)).resolves.toBe('cached-secret');
    }
    expect(mock.get).not.toHaveBeenCalled();

    await reconcileConversationKeys();
    expect(mock.get).toHaveBeenCalledTimes(2);
    expect(mock.post).not.toHaveBeenCalled();
  });
});

it('reports a failed current-DM key sync after passkey verification', async () => {
  mock.get.mockRejectedValue(new Error('Central key manifest unavailable'));
  await expect(syncKnownConversationKeys('conversation')).rejects.toThrow('Central key manifest unavailable');
  // Background sync callers still retry independently without blocking other work.
  await expect(syncKnownConversationKeys()).resolves.toBeUndefined();
});

it('syncs only the open DM after fresh proof and leaves historical keys for background work', async () => {
  mock.getAllConversations.mockResolvedValue(Array.from({ length: 150 }, (_, index) => ({ id: `other-${index}` })));
  mock.get.mockResolvedValue({ data: {
    conversationId: 'conversation', activeKeyVersion: 2, activeSuite: 'v3', activeProposalId: 'proposal',
    devices: [
      { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'source', dmPqPublicKey: 'pq', hasWrappedKeyVersions: [1, 2] },
      { id: 'device-2', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'target', dmPqPublicKey: 'pq', hasWrappedKeyVersions: [2] },
    ],
  } });

  await expect(syncKnownConversationKeys('conversation')).resolves.toBeUndefined();
  expect(mock.getAllConversations).not.toHaveBeenCalled();
  expect(mock.get).toHaveBeenCalledTimes(1);
  expect(mock.post).not.toHaveBeenCalled();
});

it('clears a stale proof banner only when its DM shows the target has the active V3 envelope', async () => {
  const health = useDMKeyHealthStore.getState();
  health.notePasskeyApprovedDevice('device-2');
  health.markProofRequiredForTargets(['device-2'], 'conversation');
  health.setProofRequired(true);
  mock.get.mockImplementation((path: string) => Promise.resolve({ data: {
    conversationId: path.includes('/other/') ? 'other' : 'conversation',
    activeKeyVersion: 2, activeSuite: 'v3', activeProposalId: 'proposal',
    devices: [
      { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'source', dmPqPublicKey: 'pq', hasWrappedKeyVersions: [2] },
      { id: 'device-2', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'target', dmPqPublicKey: 'pq', hasWrappedKeyVersions: [2] },
    ],
  } }));

  await syncKnownConversationKeys('other');
  expect(useDMKeyHealthStore.getState().reverifyForPasskeyApprovedDeviceId).toBe('device-2');
  expect(useDMKeyHealthStore.getState().proofRequired).toBe(true);

  await syncKnownConversationKeys('conversation');
  expect(useDMKeyHealthStore.getState().reverifyForPasskeyApprovedDeviceId).toBeNull();
  expect(useDMKeyHealthStore.getState().reverifyForPasskeyApprovedConversationId).toBeNull();
  expect(mock.post).not.toHaveBeenCalled();
});

describe('new DM activation', () => {
  it('uses V3 in stable builds and covers both participants', async () => {
    vi.stubEnv('DEV', false);
    expect(canInitiateDMV3()).toBe(true);
    const aliceX = x25519.utils.randomSecretKey();
    const bobX = x25519.utils.randomSecretKey();
    const alicePq = ml_kem1024.keygen();
    const bobPq = ml_kem1024.keygen();
    mock.get.mockResolvedValue({ data: {
      conversationId: 'conversation', participantUserIds: ['alice', 'bob'], activeKeyVersion: null, activeSuite: null,
      devices: [
        { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(aliceX)), dmPqPublicKey: b64(alicePq.publicKey), hasWrappedKeyVersions: [] },
        { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(bobX)), dmPqPublicKey: b64(bobPq.publicKey), hasWrappedKeyVersions: [] },
      ],
    } });
    mock.post.mockResolvedValue({ data: { success: true } });
    const result = await ensureNewConversationSecret('conversation');
    expect(result?.keyVersion).toBe(1);
    expect(mock.post).toHaveBeenCalledWith('/api/dms/conversations/conversation/keys',
      expect.objectContaining({ suite: 'v3', keyVersion: 1 }));
    const wrapped = mock.post.mock.calls[0][1].wrappedKeys;
    expect(wrapped).toHaveLength(2);
    expect(wrapped.every((entry: { wrappedConversationSecret: string }) =>
      JSON.parse(entry.wrappedConversationSecret).v === 3)).toBe(true);
  });

  it('waits for V3-ready devices instead of starting a new V2 DM', async () => {
    vi.stubEnv('DEV', false);
    expect(canInitiateDMV3()).toBe(true);
    const aliceX = x25519.utils.randomSecretKey();
    const bobX = x25519.utils.randomSecretKey();
    mock.get.mockResolvedValue({ data: {
      conversationId: 'conversation', participantUserIds: ['alice', 'bob'], activeKeyVersion: null, activeSuite: null,
      devices: [
        { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(aliceX)), dmPqPublicKey: null, hasWrappedKeyVersions: [] },
        { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(bobX)), dmPqPublicKey: null, hasWrappedKeyVersions: [] },
      ],
    } });
    const result = await ensureNewConversationSecret('conversation');
    expect(result).toBeNull();
    expect(mock.post).not.toHaveBeenCalled();
  });

  it('refuses V3 first activation when Central has no suite support', async () => {
    mock.get.mockResolvedValue({ data: { conversationId: 'conversation', activeKeyVersion: null, devices: [] } });
    await expect(ensureNewConversationSecret('conversation')).rejects.toThrow('Central must be updated');
    expect(mock.post).not.toHaveBeenCalled();
  });
});

describe('V3 envelope and consent downgrade guards', () => {
  it('rejects a classical V1 envelope for the active V3 key', async () => {
    const sourcePrivateKey = x25519.utils.randomSecretKey();
    mock.getPrivateKey.mockReturnValue(sourcePrivateKey);
    const secret = b64(new Uint8Array(32).fill(7));
    const classicalEnvelope = await wrapForDevice(secret, x25519.getPublicKey(sourcePrivateKey));
    mock.get.mockImplementation((path: string) => path.endsWith('/keys/me')
      ? Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: classicalEnvelope }] } })
      : Promise.resolve({ data: { conversationId: 'conversation', activeKeyVersion: 1, activeSuite: 'v3', activeProposalId: null,
        devices: [{ id: 'device-1', userId: 'alice', dmTrustState: 'trusted', hasWrappedKeyVersions: [1] }] } }));
    await expect(getConversationSecretForSend('conversation')).rejects.toThrow('incompatible envelope');
    expect(mock.post).not.toHaveBeenCalled();
  });

  it('still opens an old V2 envelope by its historical kid after V3 activation', async () => {
    const sourcePrivateKey = x25519.utils.randomSecretKey();
    mock.getPrivateKey.mockReturnValue(sourcePrivateKey);
    vi.mocked(getVaultConversationSecret).mockResolvedValue(null);
    const secret = b64(new Uint8Array(32).fill(9));
    const oldEnvelope = await wrapForDevice(secret, x25519.getPublicKey(sourcePrivateKey));
    mock.get.mockImplementation((path: string) => path.endsWith('/keys/me')
      ? Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: oldEnvelope }] } })
      : Promise.resolve({ data: { conversationId: 'conversation', activeKeyVersion: 2, activeSuite: 'v3',
        activeProposalId: '00000000-0000-4000-8000-000000000001',
        devices: [{ id: 'device-1', userId: 'alice', dmTrustState: 'trusted', hasWrappedKeyVersions: [1, 2] }] } }));
    await expect(loadConversationSecretForCurrentDevice('conversation', 1)).resolves.toBe(secret);
  });

  it('rejects a higher V3 epoch with no bilateral proposal, including on a fresh device', async () => {
    mock.get.mockResolvedValue({ data: { conversationId: 'conversation', activeKeyVersion: 2, activeSuite: 'v3',
      activeProposalId: null, devices: [] } });
    await expect(fetchDMKeyManifest('conversation')).rejects.toThrow('two-user upgrade record');
    localStorage.setItem('catrealm.dm-crypto-floor.device-1.conversation', JSON.stringify({ keyVersion: 1, suite: 'v2' }));
    await expect(fetchDMKeyManifest('conversation')).rejects.toThrow('two-user upgrade record');
  });
});

describe('DM key sharing proof', () => {
  it('recovers an old V2 history key after a V3 upgrade without wrapping it as V3', async () => {
    const sourcePrivateKey = x25519.utils.randomSecretKey();
    const targetPrivateKey = x25519.utils.randomSecretKey();
    mock.getPrivateKey.mockReturnValue(sourcePrivateKey);
    const secret = b64(new Uint8Array(32).fill(7));
    vi.mocked(getVaultConversationSecret).mockResolvedValue(secret);
    const sourceEnvelope = await wrapForDevice(secret, x25519.getPublicKey(sourcePrivateKey));
    const manifest = {
      conversationId: 'conversation', activeKeyVersion: 2, activeSuite: 'v3', activeProposalId: 'proposal',
      devices: [
        { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(sourcePrivateKey)), hasWrappedKeyVersions: [1, 2] },
        { id: 'bob-new', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(targetPrivateKey)), hasWrappedKeyVersions: [2] },
      ],
    } as DMKeyManifest;
    mock.get.mockImplementation((path: string) => path.endsWith('/keys/me')
      ? Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: sourceEnvelope }] } })
      : Promise.resolve({ data: manifest }));
    mock.post.mockResolvedValue({ data: { success: true } });
    expect(canRequestPeerKeyRecovery(manifest, 'bob', 'bob-new', 1)).toBe(true);
    await shareDMKeyForRecovery({
      id: 'recovery', conversationId: 'conversation', keyVersion: 1,
      requesterUserId: 'bob', requesterDeviceId: 'bob-new', approverUserId: 'alice',
      status: 'approved', requestedAt: 0, reviewUntil: null, expiresAt: 100,
    });
    expect(mock.post).toHaveBeenCalledWith('/api/dms/conversations/conversation/keys',
      expect.objectContaining({ keyVersion: 1, suite: 'v2', recoveryRequestId: 'recovery' }));
    const wrapped = mock.post.mock.calls[0][1].wrappedKeys[0].wrappedConversationSecret;
    expect(JSON.parse(wrapped).v).toBe(1);
  });

  it('requires explicit peer recovery even if a stale device record still holds that person’s key', async () => {
    const manifest = {
      conversationId: 'conversation', activeKeyVersion: 1,
      devices: [
        { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'source-key', hasWrappedKeyVersions: [1] },
        { id: 'bob-old', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'old-key', hasWrappedKeyVersions: [1] },
        { id: 'bob-new', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'new-key', hasWrappedKeyVersions: [] },
      ],
    } as DMKeyManifest;
    mock.get.mockResolvedValue({ data: manifest });
    await syncTrustedDeviceKeysForConversation('conversation', 1, 'cached-secret');
    expect(mock.post).not.toHaveBeenCalled();
    expect(canRequestPeerKeyRecovery(manifest, 'bob', 'bob-new')).toBe(true);
    expect(canRequestPeerKeyRecovery(manifest, 'bob', 'bob-old')).toBe(false);
  });

  it('requires fresh proof only when a trusted device is waiting for this key', () => {
    const manifest: DMKeyManifest = {
      conversationId: 'conversation',
      activeKeyVersion: 1,
      upgradedAt: 1,
      messageCount: 1,
      devices: [
        { id: 'device-1', userId: 'alice', deviceName: 'desktop', platform: 'desktop', dmPublicKey: 'key-1', notificationPublicKey: null, pushCapable: false, dmTrustState: 'trusted', keyShareBlocked: true, hasWrappedKeyVersions: [1] },
        { id: 'device-2', userId: 'alice', deviceName: 'browser', platform: 'web', dmPublicKey: 'key-2', notificationPublicKey: null, pushCapable: false, dmTrustState: 'trusted', hasWrappedKeyVersions: [] },
      ],
    };

    expect(needsProofToShareDMKey(manifest, 'device-1')).toBe(true);
    expect(needsProofToShareDMKey(manifest, 'device-2')).toBe(false);
    manifest.activeSuite = 'v3';
    expect(needsProofToShareDMKey(manifest, 'device-1')).toBe(false);
    manifest.devices[1].dmPqPublicKey = 'pq-key';
    expect(needsProofToShareDMKey(manifest, 'device-1')).toBe(true);
    manifest.devices[1].dmTrustState = 'untrusted';
    expect(needsProofToShareDMKey(manifest, 'device-1')).toBe(false);
    manifest.devices[1].dmTrustState = 'trusted';
    manifest.devices[1].hasWrappedKeyVersions = [1];
    expect(needsProofToShareDMKey(manifest, 'device-1')).toBe(false);
  });

  it('prompts the existing key holder after passkey self-approval only when key upload needs fresh proof', async () => {
    const sourcePrivateKey = x25519.utils.randomSecretKey();
    mock.getPrivateKey.mockReturnValue(sourcePrivateKey);
    const recipientPublicKey = x25519.getPublicKey(x25519.utils.randomSecretKey());
    const recipientPublicKeyBase64 = btoa(String.fromCharCode(...recipientPublicKey));
    const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const wrappedConversationSecret = await wrapForDevice(secret, x25519.getPublicKey(sourcePrivateKey));
    const manifest = {
      conversationId: 'conversation',
      activeKeyVersion: 1,
      devices: [
        { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'source-key', hasWrappedKeyVersions: [1] },
        { id: 'device-2', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: recipientPublicKeyBase64, trustedAt: Math.floor(Date.now() / 1000), trustedByDeviceId: 'device-2', hasWrappedKeyVersions: [] },
      ],
    };
    mock.get.mockImplementation((path: string) => path.endsWith('/keys/me')
      ? Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret }] } })
      : Promise.resolve({ data: manifest }));
    mock.post.mockRejectedValueOnce({ response: { data: { proofRequired: true } } });

    await expect(syncTrustedDeviceKeysForConversation('conversation', 1, secret)).rejects.toBeDefined();
    expect(useDMKeyHealthStore.getState().reverifyForPasskeyApprovedDeviceId).toBe('device-2');

    mock.post.mockResolvedValueOnce({ data: { success: true } });
    await syncTrustedDeviceKeysForConversation('conversation', 1, secret);
    expect(useDMKeyHealthStore.getState().reverifyForPasskeyApprovedDeviceId).toBeNull();
  });

  it('does not backfill another device from a stale cached key', async () => {
    const sourcePrivateKey = x25519.utils.randomSecretKey();
    mock.getPrivateKey.mockReturnValue(sourcePrivateKey);
    const recipientPublicKey = x25519.getPublicKey(x25519.utils.randomSecretKey());
    const activeSecret = b64(new Uint8Array(32).fill(7));
    const staleSecret = b64(new Uint8Array(32).fill(9));
    const wrappedConversationSecret = await wrapForDevice(activeSecret, x25519.getPublicKey(sourcePrivateKey));
    mock.get.mockImplementation((path: string) => path.endsWith('/keys/me')
      ? Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret }] } })
      : Promise.resolve({ data: {
          conversationId: 'conversation', activeKeyVersion: 1,
          devices: [
            { id: 'device-1', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(x25519.getPublicKey(sourcePrivateKey)), hasWrappedKeyVersions: [1] },
            { id: 'device-2', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(recipientPublicKey), hasWrappedKeyVersions: [] },
          ],
        } }));

    await expect(syncTrustedDeviceKeysForConversation('conversation', 1, staleSecret)).rejects.toThrow('different DM key');
    expect(mock.post).not.toHaveBeenCalled();
  });
});
