import type { DMEncryptionState } from '../../messaging/crypto/dmKeyStore';

export type DMAccessMode = 'checking' | 'recovery' | 'verify' | 'chat';

type LocalKeyStatus = 'match' | 'mismatch' | 'missing-local' | 'missing-server' | 'unavailable';
export type DMLockedKeyIssue = 'setup-v3' | 'awaiting-share' | 'local-key-missing'
  | 'local-key-mismatch' | 'local-key-unavailable' | 'access-denied' | 'check-failed' | 'decrypt-failed';

// A registered envelope is only proof that Central has ciphertext for this
// device. It is not proof that this installation still holds the private keys.
export function classifyLockedDMKey({ suite, registeredPq, hasEnvelope, localKeys, failure }: {
  suite: 'v2' | 'v3' | null;
  registeredPq: boolean;
  hasEnvelope: boolean;
  localKeys?: { x25519: LocalKeyStatus; mlKem1024: LocalKeyStatus } | null;
  failure?: 'denied' | 'request' | 'unwrap' | null;
}): DMLockedKeyIssue {
  if (failure === 'denied') return 'access-denied';
  if (failure === 'request') return 'check-failed';
  if (suite === 'v3' && !registeredPq) return 'setup-v3';
  if (!hasEnvelope || failure !== 'unwrap') return 'awaiting-share';
  if (!localKeys) return 'local-key-unavailable';
  const required = suite === 'v3' ? [localKeys?.x25519, localKeys?.mlKem1024] : [localKeys?.x25519];
  if (required.includes('missing-local')) return 'local-key-missing';
  if (required.includes('mismatch')) return 'local-key-mismatch';
  if (required.includes('unavailable') || required.includes('missing-server')) return 'local-key-unavailable';
  return 'decrypt-failed';
}

export function dmAccessMode({ conversationId, resolvedConversationId, encryptionState, trustState, needsKeyShareProof = false, isOfficialSystemDM }: {
  conversationId: string | null;
  resolvedConversationId: string | null;
  encryptionState: DMEncryptionState | undefined;
  trustState: string | null;
  /**
   * This device holds the key but Central will not let it share it (a
   * passkey-bound device with no fresh passkey proof, e.g. one trusted before
   * V3) while another trusted device waits for it.
   */
  needsKeyShareProof?: boolean;
  isOfficialSystemDM: boolean;
}): DMAccessMode {
  if (isOfficialSystemDM) return 'chat';
  if (!conversationId || resolvedConversationId !== conversationId || encryptionState === undefined) return 'checking';
  if (encryptionState !== 'synced' || trustState !== 'trusted') return 'recovery';
  // Block the DM until this device re-verifies with its passkey: otherwise
  // the other trusted device stays locked out with nothing here prompting it.
  if (needsKeyShareProof) return 'verify';
  return 'chat';
}
