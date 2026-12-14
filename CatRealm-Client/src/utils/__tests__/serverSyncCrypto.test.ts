import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decryptServerList,
  decryptSyncJson,
  encryptServerList,
  encryptSyncJson,
} from '../serverSyncCrypto';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

describe('encrypted account settings', () => {
  it('round trips JSON with the account sync key', async () => {
    const layout = { collapsed: { 'https://realm.test': ['rules'] }, categoryPins: {} };
    const encrypted = await encryptSyncJson(layout, 'account-sync-key');
    expect(await decryptSyncJson<typeof layout>(encrypted.payload, encrypted.iv, 'account-sync-key')).toEqual(layout);
    expect(encrypted.iv).toHaveLength(16); // 12-byte GCM nonce in base64
  });

  it('rejects another key, context, malformed nonce, and altered ciphertext', async () => {
    const encrypted = await encryptSyncJson({ pins: ['a'] }, 'account-sync-key', 'sidebar');
    expect(await decryptSyncJson(encrypted.payload, encrypted.iv, 'other-key', 'sidebar')).toBeNull();
    expect(await decryptSyncJson(encrypted.payload, encrypted.iv, 'account-sync-key', 'other-context')).toBeNull();
    expect(await decryptSyncJson(encrypted.payload, 'bad', 'account-sync-key', 'sidebar')).toBeNull();
    const altered = `${encrypted.payload.slice(0, -4)}AAAA`;
    expect(await decryptSyncJson(altered, encrypted.iv, 'account-sync-key', 'sidebar')).toBeNull();
  });

  it('uses a distinct key from the existing realm list format', async () => {
    const list = await encryptServerList({ servers: [] }, 'account-sync-key');
    expect(await decryptSyncJson(list.payload, list.iv, 'account-sync-key')).toBeNull();
    const settings = await encryptSyncJson({ servers: [] }, 'account-sync-key');
    expect(await decryptServerList(settings.payload, settings.iv, 'account-sync-key')).toBeNull();
  });
});
