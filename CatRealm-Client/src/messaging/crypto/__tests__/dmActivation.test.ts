import { webcrypto } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), getPrivateKey: vi.fn(), getVaultSecret: vi.fn(), saveVaultSecret: vi.fn(),
}));
vi.mock('../../../lib/authApi', () => ({ createAuthenticatedApi: () => ({ get: mock.get, post: mock.post }) }));
vi.mock('../../../lib/deviceIdentity', () => ({
  getLocalDeviceId: () => 'device-alice',
  requireExistingLocalDmPrivateKey: () => mock.getPrivateKey(),
}));
vi.mock('../../persistence/dmStorage', () => ({ getAllConversations: vi.fn() }));
vi.mock('../../../lib/dmKeyVault', () => ({
  getVaultConversationSecret: mock.getVaultSecret,
  saveVaultConversationSecret: mock.saveVaultSecret,
}));

import { fetchActiveConversationSecretForCurrentDevice, getConversationSecretForSend, useDMKeyHealthStore } from '../dmKeyStore';

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
let alicePqPublicKey: string;
let bobPqPublicKey: string;

function manifest(alicePublicKey: Uint8Array, bobPublicKey: Uint8Array, activeKeyVersion: number | null) {
  return {
    conversationId: 'conversation', participantUserIds: ['alice', 'bob'], activeKeyVersion,
    activeSuite: activeKeyVersion == null ? null : 'v2',
    upgradedAt: activeKeyVersion ? 1 : null, messageCount: 1,
    devices: [
      { id: 'device-alice', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: b64(alicePublicKey), dmPqPublicKey: alicePqPublicKey, hasWrappedKeyVersions: activeKeyVersion ? [activeKeyVersion] : [] },
      { id: 'device-bob', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: b64(bobPublicKey), dmPqPublicKey: bobPqPublicKey, hasWrappedKeyVersions: activeKeyVersion ? [activeKeyVersion] : [] },
    ],
  };
}

async function wrapWinnerSecret(secret: string, recipientPublicKey: Uint8Array) {
  const ephemeralPrivateKey = x25519.utils.randomSecretKey();
  const shared = x25519.getSharedSecret(ephemeralPrivateKey, recipientPublicKey);
  const material = await crypto.subtle.importKey('raw', shared as BufferSource, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256',
    salt: new TextEncoder().encode('conversation'),
    info: new TextEncoder().encode('catrealm:dm-wrap:v1:1'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, fromB64(secret) as BufferSource);
  return JSON.stringify({ v: 1, epk: b64(x25519.getPublicKey(ephemeralPrivateKey)), iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  alicePqPublicKey = b64(ml_kem1024.keygen().publicKey);
  bobPqPublicKey = b64(ml_kem1024.keygen().publicKey);
  mock.getVaultSecret.mockResolvedValue(null);
  mock.saveVaultSecret.mockResolvedValue(undefined);
  useDMKeyHealthStore.setState({ accountId: 'alice', updatedConversations: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('first V3 DM key activation and V2 winner compatibility', () => {
  it('saves an accepted V3 key and refreshes the encryption badge without a socket event', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    mock.get.mockResolvedValue({ data: manifest(x25519.getPublicKey(alice), x25519.getPublicKey(bob), null) });
    mock.post.mockResolvedValue({ data: { success: true } });

    const result = await getConversationSecretForSend('conversation');

    expect(result?.keyVersion).toBe(1);
    expect(fromB64(result!.secret)).toHaveLength(32);
    expect(mock.saveVaultSecret).toHaveBeenCalledWith('conversation', 1, result!.secret);
    expect(mock.post).toHaveBeenCalledTimes(1);
    expect(mock.post).toHaveBeenCalledWith('/api/dms/conversations/conversation/keys',
      expect.objectContaining({ suite: 'v3', keyVersion: 1 }));
    expect(mock.post.mock.calls[0][1].wrappedKeys).toHaveLength(2);
    expect(mock.post.mock.calls[0][1].wrappedKeys.every((entry: { wrappedConversationSecret: string }) =>
      JSON.parse(entry.wrappedConversationSecret).v === 3)).toBe(true);
    expect(useDMKeyHealthStore.getState().updatedConversations.conversation).toBe(1);
  });

  it('uses the winning key after a first-activation conflict and never saves the losing key', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    const alicePublic = x25519.getPublicKey(alice);
    const bobPublic = x25519.getPublicKey(bob);
    const winnerSecret = b64(new Uint8Array(32).fill(7));
    const wrappedWinner = await wrapWinnerSecret(winnerSecret, alicePublic);
    mock.getPrivateKey.mockReturnValue(alice);
    let manifestReads = 0;
    mock.get.mockImplementation((path: string) => {
      if (path.endsWith('/key-manifest')) {
        manifestReads++;
        return Promise.resolve({ data: manifest(alicePublic, bobPublic, manifestReads <= 2 ? null : 1) });
      }
      if (path.endsWith('/keys/me')) return Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: wrappedWinner }] } });
      throw new Error(`Unexpected GET ${path}`);
    });
    mock.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_KEY_ALREADY_ACTIVE', activeKeyVersion: 1 } } });

    const result = await getConversationSecretForSend('conversation');

    expect(result).toEqual({ secret: winnerSecret, keyVersion: 1 });
    expect(mock.get).toHaveBeenCalledWith('/api/dms/conversations/conversation/keys/me', { params: { deviceId: 'device-alice' } });
    expect(mock.saveVaultSecret).toHaveBeenCalledExactlyOnceWith('conversation', 1, winnerSecret);
    expect(mock.post).toHaveBeenCalledTimes(1);
    expect(useDMKeyHealthStore.getState().updatedConversations.conversation).toBe(1);
  });

  it('fetches the winner envelope even when a stale key is cached, then fails closed on vault conflict', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    const alicePublic = x25519.getPublicKey(alice);
    const bobPublic = x25519.getPublicKey(bob);
    const staleSecret = b64(new Uint8Array(32).fill(9));
    const winnerSecret = b64(new Uint8Array(32).fill(7));
    const wrappedWinner = await wrapWinnerSecret(winnerSecret, alicePublic);
    mock.getVaultSecret.mockResolvedValue(staleSecret);
    mock.getPrivateKey.mockReturnValue(alice);
    mock.saveVaultSecret.mockRejectedValue(new Error('DM key version already has a different secret'));
    let manifestReads = 0;
    mock.get.mockImplementation((path: string) => {
      if (path.endsWith('/key-manifest')) {
        manifestReads++;
        return Promise.resolve({ data: manifest(alicePublic, bobPublic, manifestReads <= 2 ? null : 1) });
      }
      if (path.endsWith('/keys/me')) return Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: wrappedWinner }] } });
      throw new Error(`Unexpected GET ${path}`);
    });
    mock.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_KEY_ALREADY_ACTIVE' } } });

    await expect(getConversationSecretForSend('conversation')).rejects.toThrow('different secret');
    expect(mock.get).toHaveBeenCalledWith('/api/dms/conversations/conversation/keys/me', { params: { deviceId: 'device-alice' } });
    expect(mock.getVaultSecret).not.toHaveBeenCalled();
    expect(mock.saveVaultSecret).toHaveBeenCalledWith('conversation', 1, winnerSecret);
    expect(mock.saveVaultSecret).not.toHaveBeenCalledWith('conversation', 1, staleSecret);
    expect(useDMKeyHealthStore.getState().updatedConversations.conversation).toBeUndefined();
  });

  it('reads only the active server envelope without trusting or changing the vault', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    const alicePublic = x25519.getPublicKey(alice);
    const winnerSecret = b64(new Uint8Array(32).fill(7));
    const wrappedWinner = await wrapWinnerSecret(winnerSecret, alicePublic);
    mock.getPrivateKey.mockReturnValue(alice);
    mock.getVaultSecret.mockResolvedValue(b64(new Uint8Array(32).fill(9)));
    mock.get.mockImplementation((path: string) => path.endsWith('/key-manifest')
      ? Promise.resolve({ data: manifest(alicePublic, x25519.getPublicKey(bob), 1) })
      : Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: wrappedWinner }] } }));

    await expect(fetchActiveConversationSecretForCurrentDevice('conversation', 1)).resolves.toBe(winnerSecret);
    await expect(fetchActiveConversationSecretForCurrentDevice('conversation', 2)).resolves.toBeNull();
    expect(mock.get).toHaveBeenCalledTimes(3);
    expect(mock.getVaultSecret).not.toHaveBeenCalled();
    expect(mock.saveVaultSecret).not.toHaveBeenCalled();
    expect(mock.post).not.toHaveBeenCalled();
  });

  it('refuses a stale cached key on an ordinary send after a Central restore', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    const alicePublic = x25519.getPublicKey(alice);
    const winnerSecret = b64(new Uint8Array(32).fill(7));
    const staleSecret = b64(new Uint8Array(32).fill(9));
    const wrappedWinner = await wrapWinnerSecret(winnerSecret, alicePublic);
    mock.getPrivateKey.mockReturnValue(alice);
    mock.getVaultSecret.mockResolvedValue(staleSecret);
    mock.get.mockImplementation((path: string) => path.endsWith('/key-manifest')
      ? Promise.resolve({ data: manifest(alicePublic, x25519.getPublicKey(bob), 1) })
      : Promise.resolve({ data: { keys: [{ keyVersion: 1, wrappedConversationSecret: wrappedWinner }] } }));

    await expect(getConversationSecretForSend('conversation')).rejects.toThrow('different DM key');
    expect(mock.post).not.toHaveBeenCalled();
    expect(mock.saveVaultSecret).not.toHaveBeenCalled();
  });

  it('fails closed when the winning key is unavailable to this device', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    const alicePublic = x25519.getPublicKey(alice);
    const bobPublic = x25519.getPublicKey(bob);
    let manifestReads = 0;
    mock.get.mockImplementation((path: string) => {
      if (path.endsWith('/key-manifest')) {
        manifestReads++;
        return Promise.resolve({ data: manifest(alicePublic, bobPublic, manifestReads <= 2 ? null : 1) });
      }
      if (path.endsWith('/keys/me')) return Promise.resolve({ data: { keys: [] } });
      throw new Error(`Unexpected GET ${path}`);
    });
    mock.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_KEY_ALREADY_ACTIVE' } } });

    await expect(getConversationSecretForSend('conversation')).rejects.toThrow('No DM key available');
    expect(mock.saveVaultSecret).not.toHaveBeenCalled();
    expect(useDMKeyHealthStore.getState().updatedConversations.conversation).toBeUndefined();
  });

  it('does not retry unrelated key-upload failures', async () => {
    const alice = x25519.utils.randomSecretKey();
    const bob = x25519.utils.randomSecretKey();
    mock.get.mockResolvedValue({ data: manifest(x25519.getPublicKey(alice), x25519.getPublicKey(bob), null) });
    mock.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_RECOVERY_REQUIRED' } } });

    await expect(getConversationSecretForSend('conversation')).rejects.toMatchObject({ response: { data: { code: 'DM_RECOVERY_REQUIRED' } } });
    expect(mock.get).toHaveBeenCalledTimes(2);
    expect(mock.saveVaultSecret).not.toHaveBeenCalled();
  });
});
