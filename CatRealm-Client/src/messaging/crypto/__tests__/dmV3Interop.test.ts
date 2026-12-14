import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

const h = vi.hoisted(() => ({ decapsulate: vi.fn(), deviceId: 'device-v3-interop' }));
vi.mock('../../../lib/deviceIdentity', () => ({
  getLocalDeviceId: () => h.deviceId,
  requireExistingLocalDmPrivateKey: () => new Uint8Array(32).fill(0x11),
}));
vi.mock('../../../lib/pqDeviceKeys', () => ({
  decapsulateForCurrentDevice: (...args: unknown[]) => h.decapsulate(...args),
}));

import { base64ToBytes } from '../base64';
import { unwrapDMSecretV3, wrapDMSecretV3 } from '../dmHybridWrap';
import { commitDMV3Secret, dmV3AcceptanceTranscript, dmV3ProposalTranscript,
  hashDMV3Envelopes, hashDMV3Roster, signDMV3Mac } from '../dmV3UpgradeCrypto';
import type { DMKeyManifest } from '../dmKeyStore';

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../test/fixtures/dm-v3-envelope.json'), 'utf8')) as {
  conversationId: string; keyVersion: number; recipientDeviceId: string;
  recipientKemSeed: string; recipientKemPublicKey: string; recipientX25519PublicKey: string;
  conversationSecret: string; envelope: string;
  transcriptVector: {
    roster: DMKeyManifest['devices']; wrappedKeys: Array<{ deviceId: string; wrappedConversationSecret: string }>;
    v2Secret: string; proposalId: string; proposerUserId: string; acceptorUserId: string;
    sourceKeyVersion: number; targetKeyVersion: number;
    rosterHash: string; envelopesHash: string; keyCommitment: string;
    proposalMac: string; acceptanceMac: string;
  };
};

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  h.deviceId = fixture.recipientDeviceId;
  h.decapsulate.mockImplementation((_deviceId: string, cipherText: Uint8Array) => {
    const keyPair = ml_kem1024.keygen(base64ToBytes(fixture.recipientKemSeed));
    return ml_kem1024.decapsulate(cipherText, keyPair.secretKey);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('V3 desktop/mobile key-wrap interoperability', () => {
  it('opens an independently generated Node/ML-KEM-1024 fixture', async () => {
    await expect(unwrapDMSecretV3(fixture.envelope, fixture.conversationId, fixture.keyVersion))
      .resolves.toBe(fixture.conversationSecret);
  });

  it('round-trips a fresh envelope with the shared suite', async () => {
    const wrapped = await wrapDMSecretV3(fixture.conversationSecret, fixture.recipientX25519PublicKey,
      fixture.recipientKemPublicKey, fixture.conversationId, fixture.keyVersion, fixture.recipientDeviceId);
    await expect(unwrapDMSecretV3(wrapped, fixture.conversationId, fixture.keyVersion))
      .resolves.toBe(fixture.conversationSecret);
  });

  it('rejects a changed conversation, epoch, or recipient device', async () => {
    await expect(unwrapDMSecretV3(fixture.envelope, 'another-conversation', fixture.keyVersion)).rejects.toThrow();
    await expect(unwrapDMSecretV3(fixture.envelope, fixture.conversationId, fixture.keyVersion + 1)).rejects.toThrow();
    h.deviceId = 'another-device';
    await expect(unwrapDMSecretV3(fixture.envelope, fixture.conversationId, fixture.keyVersion)).rejects.toThrow();
  });

  it('matches independent roster, envelope, commitment, and approval MAC vectors', async () => {
    const vector = fixture.transcriptVector;
    expect(await hashDMV3Roster({ devices: vector.roster } as DMKeyManifest)).toBe(vector.rosterHash);
    expect(await hashDMV3Envelopes(vector.wrappedKeys)).toBe(vector.envelopesHash);
    expect(await commitDMV3Secret(fixture.conversationSecret)).toBe(vector.keyCommitment);
    const proposal = {
      proposalId: vector.proposalId, proposerUserId: vector.proposerUserId,
      sourceKeyVersion: vector.sourceKeyVersion, targetKeyVersion: vector.targetKeyVersion,
      rosterHash: vector.rosterHash, envelopesHash: vector.envelopesHash, keyCommitment: vector.keyCommitment,
    };
    expect(await signDMV3Mac(vector.v2Secret, dmV3ProposalTranscript(fixture.conversationId, proposal)))
      .toBe(vector.proposalMac);
    expect(await signDMV3Mac(vector.v2Secret, dmV3AcceptanceTranscript(fixture.conversationId, proposal, vector.acceptorUserId)))
      .toBe(vector.acceptanceMac);
  });
});
