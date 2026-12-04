import { useState } from 'react';
import { dismissLegacyDMKeyNotice, getLegacyDMKeyDiagnostics, reviewLegacyDMConversations, secureVerifiedLegacyDMKeys, useDMVaultStatus, type LegacyDMConversationReview, type LegacyDMKeyDiagnostics, type LegacyDMKeyMigrationResult } from '../../lib/dmKeyVault';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

export function DMVaultNotice() {
  const reason = useDMVaultStatus((state) => state.reason);
  const issue = useDMVaultStatus((state) => state.issue);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<LegacyDMKeyDiagnostics | null>(null);
  const [conversationReview, setConversationReview] = useState<LegacyDMConversationReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [migrationLoading, setMigrationLoading] = useState(false);
  const [migrationResult, setMigrationResult] = useState<LegacyDMKeyMigrationResult | null>(null);

  async function identifyConversations() {
    setReviewLoading(true);
    setReviewError(null);
    setConversationReview(null);
    try {
      setConversationReview(await reviewLegacyDMConversations());
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Could not identify old DM key entries.');
    } finally {
      setReviewLoading(false);
    }
  }

  async function secureOldKeys() {
    setMigrationLoading(true);
    setReviewError(null);
    setMigrationResult(null);
    try {
      const result = await secureVerifiedLegacyDMKeys();
      setMigrationResult(result);
      setDiagnostics(getLegacyDMKeyDiagnostics());
      setConversationReview(await reviewLegacyDMConversations());
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Could not secure old DM keys.');
    } finally {
      setMigrationLoading(false);
    }
  }

  if (!reason) return null;

  return (
    <>
      <div role="alert" className="bg-amber-500 text-black text-sm font-semibold px-3 py-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center">
        <span>{reason}</span>
        {issue === 'legacy' && (
          <button type="button" onClick={() => { setDiagnostics(getLegacyDMKeyDiagnostics()); setConversationReview(null); setMigrationResult(null); setReviewError(null); setReviewOpen(true); }} className="rounded border border-black/50 px-2 py-1 text-xs font-bold hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black">
            Review old keys
          </button>
        )}
      </div>
      <Modal open={reviewOpen && issue === 'legacy'} onClose={() => setReviewOpen(false)} title="Old DM key copies">
        <div className="space-y-3 text-sm text-text-secondary">
          {diagnostics && (
            <div role="status" className="rounded border border-border bg-bg-elevated px-3 py-2 text-text-primary">
              <p>Old-key storage entries on this installation: {diagnostics.entries} ({diagnostics.plausibleKeys} look like DM keys).</p>
              <p>Account marker: {diagnostics.accountMarker}. Device marker: {diagnostics.deviceMarker}. Saved session: {diagnostics.sessionMarker}.</p>
            </div>
          )}
          <p>Older CatRealm versions left plaintext DM key copies on this installation. Their account and device markers may have been added when signing out, so even matching markers cannot prove who wrote every key. CatRealm has kept these copies for reviewed recovery.</p>
          <div className="rounded border border-border bg-bg-elevated p-3 space-y-2">
            <p>Check which DMs these old key entries name for your signed-in account. This only compares conversation IDs; it does not reveal, move, or delete keys.</p>
            <Button variant="secondary" onClick={() => void identifyConversations()} disabled={reviewLoading}>
              {reviewLoading ? 'Checking DMs…' : 'Show matching DM usernames'}
            </Button>
            {conversationReview && (
              <div role="status" className="space-y-1">
                {conversationReview.matches.length > 0 ? (
                  <ul className="list-disc pl-5">
                    {conversationReview.matches.map((match) => <li key={match.username}>@{match.username}: {match.entries} old key {match.entries === 1 ? 'entry' : 'entries'}</li>)}
                  </ul>
                ) : <p>No old key entries matched a DM accessible to this account.</p>}
                {conversationReview.unidentified > 0 && <p>{conversationReview.unidentified} {conversationReview.unidentified === 1 ? 'entry' : 'entries'} could not be matched to a DM in this account.</p>}
                <p>A match does not prove which account originally saved the key or whether older messages can be decrypted.</p>
              </div>
            )}
            {reviewError && <p role="alert" className="text-danger">{reviewError}</p>}
          </div>
          <p>Your device can be trusted and your current DMs can work normally while this warning is visible. Account &amp; Security does not resolve ownership of these old copies.</p>
          <p>If this is your only account here, check that your older DMs still open. If multiple accounts use this installation, check older DMs under each one. If a chat has locked messages, use its key recovery flow with a device or peer that still holds the key. Keep this app’s data until you have verified those messages are recoverable. CatRealm does not automatically move or delete these old copies.</p>
          <p>After checking the matching usernames, you can secure copies that match the active key wrapped for this device by Central or match a key already in this account’s encrypted vault. Copies without proof stay on this installation for recovery. Key values are checked on this device and are never sent to Central.</p>
          {migrationResult && <p role="status">Secured {migrationResult.secured} old key {migrationResult.secured === 1 ? 'copy' : 'copies'}; {migrationResult.remaining} still need review.</p>}
          <p>You can dismiss this reminder after reading it. The old copies remain unencrypted on this installation, and the reminder will return if new old-key entries appear.</p>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => void secureOldKeys()} disabled={!conversationReview || reviewLoading || migrationLoading}>
              {migrationLoading ? 'Checking old keys…' : 'Secure verified keys'}
            </Button>
            <Button variant="secondary" onClick={() => { dismissLegacyDMKeyNotice(); setReviewOpen(false); }}>Dismiss reminder</Button>
            <Button variant="secondary" onClick={() => setReviewOpen(false)}>Close</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
