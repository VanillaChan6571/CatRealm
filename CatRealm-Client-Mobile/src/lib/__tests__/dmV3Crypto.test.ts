import fixture from '../../../../test/fixtures/dm-v3-envelope.json';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import {
  unwrapV3ConversationSecret, wrapV3ConversationSecret, v3Base64ToBytes, v3BytesToBase64,
  v3RosterHash, v3EnvelopesHash, v3KeyCommitment, v3ProposalMac, v3AcceptanceMac,
} from '../dmV3Crypto';

jest.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(length),
}));

test('mobile opens the independent Node V3 envelope fixture', () => {
  expect(unwrapV3ConversationSecret(
    fixture.envelope, fixture.conversationId, fixture.keyVersion, fixture.recipientDeviceId,
    v3Base64ToBytes(fixture.recipientX25519PrivateKey, 32), v3Base64ToBytes(fixture.recipientKemSeed, 64),
  )).toBe(fixture.conversationSecret);
});

test('V3 envelope is bound to the conversation, key epoch, and recipient device', () => {
  const privateKey = v3Base64ToBytes(fixture.recipientX25519PrivateKey, 32);
  const kemSeed = v3Base64ToBytes(fixture.recipientKemSeed, 64);
  expect(() => unwrapV3ConversationSecret(fixture.envelope, 'other-conversation', fixture.keyVersion,
    fixture.recipientDeviceId, privateKey, kemSeed)).toThrow();
  expect(() => unwrapV3ConversationSecret(fixture.envelope, fixture.conversationId, fixture.keyVersion + 1,
    fixture.recipientDeviceId, privateKey, kemSeed)).toThrow();
  expect(() => unwrapV3ConversationSecret(fixture.envelope, fixture.conversationId, fixture.keyVersion,
    'other-device', privateKey, kemSeed)).toThrow();
});

test('mobile hybrid wrap opens with both recipient private keys', () => {
  const kemSeed = v3Base64ToBytes(fixture.recipientKemSeed, 64);
  expect(v3BytesToBase64(ml_kem1024.keygen(kemSeed).publicKey)).toBe(fixture.recipientKemPublicKey);
  const wrapped = wrapV3ConversationSecret(fixture.conversationSecret, fixture.recipientX25519PublicKey,
    fixture.recipientKemPublicKey, fixture.conversationId, fixture.keyVersion, fixture.recipientDeviceId);
  expect(unwrapV3ConversationSecret(wrapped, fixture.conversationId, fixture.keyVersion, fixture.recipientDeviceId,
    v3Base64ToBytes(fixture.recipientX25519PrivateKey, 32), kemSeed)).toBe(fixture.conversationSecret);
});

test('mobile upgrade transcript matches the independent Node fixture', () => {
  const vector = fixture.transcriptVector;
  expect(v3RosterHash(vector.roster)).toBe(vector.rosterHash);
  expect(v3EnvelopesHash(vector.wrappedKeys)).toBe(vector.envelopesHash);
  expect(v3KeyCommitment(fixture.conversationSecret)).toBe(vector.keyCommitment);
  const transcript = { conversationId: fixture.conversationId, proposalId: vector.proposalId,
    proposerUserId: vector.proposerUserId, sourceKeyVersion: vector.sourceKeyVersion,
    targetKeyVersion: vector.targetKeyVersion, rosterHash: vector.rosterHash,
    keyCommitment: vector.keyCommitment, envelopesHash: vector.envelopesHash };
  expect(v3ProposalMac(vector.v2Secret, transcript)).toBe(vector.proposalMac);
  expect(v3AcceptanceMac(vector.v2Secret, transcript, vector.acceptorUserId)).toBe(vector.acceptanceMac);
});
