import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { x25519 } from '@noble/curves/ed25519.js';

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
}));
vi.mock('../../persistence/dmStorage', () => ({ getAllConversations: mock.getAllConversations }));
vi.mock('../../../lib/dmKeyVault', () => ({
  getVaultConversationSecret: vi.fn().mockResolvedValue('cached-secret'),
  saveVaultConversationSecret: vi.fn(),
}));

import { canRequestPeerKeyRecovery, loadConversationSecretForCurrentDevice, needsProofToShareDMKey, reconcileConversationKeys, syncTrustedDeviceKeysForConversation, useDMKeyHealthStore, type DMKeyManifest } from '../dmKeyStore';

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
    proofRequired: false,
  });
});
afterEach(() => vi.unstubAllGlobals());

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

describe('DM key sharing proof', () => {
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
