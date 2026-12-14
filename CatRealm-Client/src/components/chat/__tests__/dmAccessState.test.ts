import { describe, expect, it } from 'vitest';
import { classifyLockedDMKey, dmAccessMode } from '../dmAccessState';

const ready = {
  conversationId: 'current', resolvedConversationId: 'current',
  encryptionState: 'synced' as const, trustState: 'trusted', isOfficialSystemDM: false,
};

describe('DM access page policy', () => {
  it('hides content until the active conversation manifest resolves', () => {
    expect(dmAccessMode({ ...ready, resolvedConversationId: 'previous' })).toBe('checking');
    expect(dmAccessMode({ ...ready, encryptionState: undefined })).toBe('checking');
  });

  it('keeps a usable V2 DM open while V3 upgrade is pending', () => {
    expect(dmAccessMode(ready)).toBe('chat');
  });

  it('shows recovery for a missing active key, a new DM, or an untrusted device retaining a key', () => {
    expect(dmAccessMode({ ...ready, encryptionState: 'locked' })).toBe('recovery');
    expect(dmAccessMode({ ...ready, encryptionState: 'pending' })).toBe('recovery');
    expect(dmAccessMode({ ...ready, trustState: 'untrusted' })).toBe('recovery');
  });

  it('blocks a key-holding device that needs a fresh passkey proof before it can share keys', () => {
    expect(dmAccessMode({ ...ready, needsKeyShareProof: true })).toBe('verify');
    // Recovery still wins when the device cannot open the DM at all.
    expect(dmAccessMode({ ...ready, encryptionState: 'locked', needsKeyShareProof: true })).toBe('recovery');
    expect(dmAccessMode({ ...ready, isOfficialSystemDM: true, needsKeyShareProof: true })).toBe('chat');
  });

  it('keeps official system messages available without a DM key', () => {
    expect(dmAccessMode({ ...ready, isOfficialSystemDM: true, encryptionState: 'pending' })).toBe('chat');
  });
});

describe('locked DM key diagnosis', () => {
  const v3 = { suite: 'v3' as const, registeredPq: true, hasEnvelope: true };

  it('offers V3 registration when an older trusted device has no PQ key or envelope', () => {
    expect(classifyLockedDMKey({ ...v3, registeredPq: false, hasEnvelope: false })).toBe('setup-v3');
  });

  it('distinguishes an envelope awaiting a peer from local key loss', () => {
    expect(classifyLockedDMKey({ ...v3, hasEnvelope: false })).toBe('awaiting-share');
    expect(classifyLockedDMKey({ ...v3, failure: 'unwrap', localKeys: {
      x25519: 'match', mlKem1024: 'missing-local',
    } })).toBe('local-key-missing');
    expect(classifyLockedDMKey({ ...v3, failure: 'unwrap', localKeys: {
      x25519: 'mismatch', mlKem1024: 'match',
    } })).toBe('local-key-mismatch');
  });

  it('does not diagnose key loss from a Central request error', () => {
    expect(classifyLockedDMKey({ ...v3, failure: 'denied' })).toBe('access-denied');
    expect(classifyLockedDMKey({ ...v3, failure: 'request' })).toBe('check-failed');
    expect(classifyLockedDMKey({ ...v3, failure: 'unwrap', localKeys: null })).toBe('local-key-unavailable');
    expect(classifyLockedDMKey({ ...v3, failure: 'unwrap', localKeys: {
      x25519: 'match', mlKem1024: 'match',
    } })).toBe('decrypt-failed');
  });
});
