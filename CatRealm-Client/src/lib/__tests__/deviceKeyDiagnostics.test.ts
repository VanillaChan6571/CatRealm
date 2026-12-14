import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../authApi', () => ({ createAuthenticatedApi: vi.fn() }));

import {
  compareLocalDmDevicePublicKeys, getExistingLocalDmPublicKey, getLocalDeviceDescriptor,
  requireExistingLocalDmPrivateKey,
} from '../deviceIdentity';
import {
  decapsulateForCurrentDevice, forgetLocalPqDeviceKey, getExistingLocalPqPublicKey,
} from '../pqDeviceKeys';

const DEVICE_ID = 'device-aaaaaaaaaaaaaaaa';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
});

describe('existing desktop DM keys', () => {
  it('does not create a device identity while checking missing keys', async () => {
    expect(getExistingLocalDmPublicKey()).toBeNull();
    expect(() => requireExistingLocalDmPrivateKey()).toThrow('unavailable');
    expect(await getExistingLocalPqPublicKey(DEVICE_ID)).toBeNull();
    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: 'server-x', dmPqPublicKey: 'server-pq',
    })).toEqual({ deviceIdMatches: false, x25519: 'missing-local', mlKem1024: 'missing-local' });
    expect(localStorage.length).toBe(0);
  });

  it('compares registered public keys without returning or changing private keys', async () => {
    localStorage.setItem('catrealm.device-id', DEVICE_ID);
    const registered = await getLocalDeviceDescriptor();
    const before = localStorage.getItem(`catrealm.device-dm-private-key.${DEVICE_ID}`);

    expect(getExistingLocalDmPublicKey()).toBe(registered.dmPublicKey);
    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: registered.dmPublicKey, dmPqPublicKey: registered.dmPqPublicKey,
    })).toEqual({ deviceIdMatches: true, x25519: 'match', mlKem1024: 'match' });
    expect(localStorage.getItem(`catrealm.device-dm-private-key.${DEVICE_ID}`)).toBe(before);

    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: 'different-x', dmPqPublicKey: 'different-pq',
    })).toEqual({ deviceIdMatches: true, x25519: 'mismatch', mlKem1024: 'mismatch' });
  });

  it('does not regenerate a missing X25519 private key on a decrypt path', async () => {
    localStorage.setItem('catrealm.device-id', DEVICE_ID);
    const registered = await getLocalDeviceDescriptor();
    localStorage.removeItem(`catrealm.device-dm-private-key.${DEVICE_ID}`);

    expect(getExistingLocalDmPublicKey()).toBeNull();
    expect(() => requireExistingLocalDmPrivateKey()).toThrow('unavailable');
    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: registered.dmPublicKey, dmPqPublicKey: registered.dmPqPublicKey,
    })).toEqual({ deviceIdMatches: true, x25519: 'missing-local', mlKem1024: 'match' });
    expect(localStorage.getItem(`catrealm.device-dm-private-key.${DEVICE_ID}`)).toBeNull();
  });

  it('does not regenerate a missing ML-KEM seed while decapsulating an existing envelope', async () => {
    localStorage.setItem('catrealm.device-id', DEVICE_ID);
    const registered = await getLocalDeviceDescriptor();
    const pqPublicKey = await getExistingLocalPqPublicKey(DEVICE_ID);
    expect(pqPublicKey).not.toBeNull();
    const { cipherText, sharedSecret } = ml_kem1024.encapsulate(pqPublicKey!);
    expect(await decapsulateForCurrentDevice(DEVICE_ID, cipherText)).toEqual(sharedSecret);

    await forgetLocalPqDeviceKey(DEVICE_ID);
    await expect(decapsulateForCurrentDevice(DEVICE_ID, cipherText)).rejects.toThrow('unavailable');
    expect(await getExistingLocalPqPublicKey(DEVICE_ID)).toBeNull();
    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: registered.dmPublicKey, dmPqPublicKey: registered.dmPqPublicKey,
    })).toEqual({ deviceIdMatches: true, x25519: 'match', mlKem1024: 'missing-local' });
    expect(await getExistingLocalPqPublicKey(DEVICE_ID)).toBeNull();
  });

  it('marks corrupt local keys unavailable without exposing them', async () => {
    localStorage.setItem('catrealm.device-id', DEVICE_ID);
    localStorage.setItem(`catrealm.device-dm-private-key.${DEVICE_ID}`, 'corrupt');
    expect(await compareLocalDmDevicePublicKeys({
      id: DEVICE_ID, dmPublicKey: 'server-x', dmPqPublicKey: null,
    })).toEqual({ deviceIdMatches: true, x25519: 'unavailable', mlKem1024: 'missing-local' });
    expect(() => requireExistingLocalDmPrivateKey()).toThrow('invalid');
  });
});
