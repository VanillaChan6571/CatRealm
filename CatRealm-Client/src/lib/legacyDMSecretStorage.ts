// Pre-vault clients stored conversation keys in unlabelled plaintext entries.
// Owner/device markers did not reliably identify each entry. Erase every old
// plaintext copy when a session ends or this installation's current device is
// revoked. Account-scoped encrypted vaults are separate databases. Any old
// secret that was never migrated to a vault cannot be recovered after sign-out.
export function clearLegacyPlaintextDMSecrets() {
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => !!key && key.startsWith('catrealm.dm-conversation-secret.'));
  for (const key of keys) localStorage.removeItem(key);
  localStorage.removeItem('catrealm.dm-conversation-secret-owner');
  localStorage.removeItem('catrealm.dm-conversation-secret-device');
  localStorage.removeItem('catrealm.dm-legacy-notice-dismissed');
}
