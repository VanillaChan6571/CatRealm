import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { AUTH_BASE, createAuthenticatedApi } from '../../lib/authApi';
import { getLocalDeviceId, registerCurrentDevice } from '../../lib/deviceIdentity';
import { getSocket } from '../../lib/socket';
import { useAuthStore } from '../../stores/authStore';
import { useDMStore } from '../../stores/dmStore';
import { acceptDMV3Upgrade, activeDMSuite, canInitiateDMV3, cancelDMV3Upgrade, getDMV3UpgradeStatus,
  proposeDMV3Upgrade, useDMKeyHealthStore } from '../../messaging/crypto/dmKeyStore';

type UpgradeStatus = Awaited<ReturnType<typeof getDMV3UpgradeStatus>>;
const MAX_V3_TRUSTED_DEVICES = 32;

export function DMV3UpgradeBanner({ conversationId, otherUsername, onOpenAccountSecurity }: {
  conversationId: string;
  otherUsername: string;
  onOpenAccountSecurity: () => void;
}) {
  const userId = useAuthStore((state) => state.user?.id);
  const [status, setStatus] = useState<UpgradeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [needsStepUp, setNeedsStepUp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const refreshRevision = useRef(0);

  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current;
    try {
      const next = await getDMV3UpgradeStatus(conversationId);
      if (refreshRevision.current === revision && useAuthStore.getState().user?.id === userId) {
        setStatus(next);
        setRefreshError(null);
      }
    } catch (cause) {
      if (refreshRevision.current === revision && useAuthStore.getState().user?.id === userId) {
        setStatus(null);
        setRefreshError(cause instanceof Error ? cause.message : 'Could not check this DM’s encryption status.');
      }
    }
  }, [conversationId, userId]);

  useEffect(() => {
    setNeedsStepUp(false);
    setTotpCode('');
  }, [conversationId, userId]);

  useEffect(() => {
    let active = true;
    const update = () => { if (active) void refresh(); };
    const socket = getSocket(AUTH_BASE);
    socket?.on('dm:v3-upgrade:updated', update);
    socket?.on('dm:keys:updated', update);
    socket?.on('device:trust-updated', update);
    const poll = window.setInterval(update, 30_000);
    update();
    return () => {
      active = false;
      refreshRevision.current += 1;
      window.clearInterval(poll);
      socket?.off('dm:v3-upgrade:updated', update);
      socket?.off('dm:keys:updated', update);
      socket?.off('device:trust-updated', update);
    };
  }, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
      useDMKeyHealthStore.getState().markConversationKeysUpdated(conversationId);
      void useDMStore.getState().loadMessages(conversationId);
    } catch (cause) {
      const response = (cause as { response?: { data?: { code?: string; error?: string } } })?.response;
      if (response?.data?.code === 'STEP_UP_REQUIRED') {
        setNeedsStepUp(true);
        setError('Enter your six-digit authenticator code to add this device’s V3 key, or use Account & Security for a passkey.');
      } else {
        setError(response?.data?.error || (cause instanceof Error ? cause.message : 'V3 upgrade failed.'));
      }
    } finally { setBusy(false); }
  };

  const registerV3Key = (withTotp: boolean) => run(async () => {
    if (withTotp) await createAuthenticatedApi().post('/api/security/step-up', { totpCode });
    await registerCurrentDevice();
    setNeedsStepUp(false);
    setTotpCode('');
  });

  if (refreshError) return <div role="alert" className="mx-4 mt-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
    Could not verify this DM’s encryption status: {refreshError}
    <button type="button" onClick={() => void refresh()} className="ml-2 underline">Retry status check</button>
  </div>;
  if (!status) return null;
  const { manifest, proposal, canAccept, verificationPending, error: proposalError } = status;
  const suite = activeDMSuite(manifest);
  const localDevice = manifest.devices.find((device) => device.id === getLocalDeviceId() && device.userId === userId);
  const localReady = localDevice?.dmTrustState === 'trusted' && Boolean(localDevice.dmPublicKey && localDevice.dmPqPublicKey);
  const localNeedsSetup = localDevice?.dmTrustState === 'trusted' && !localReady;
  const stepUpInput = localNeedsSetup && needsStepUp ? <label className="mt-3 flex w-full flex-col gap-1 text-sm text-text-secondary">
    <span>Six-digit authenticator code</span>
    <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={totpCode}
      onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
      className="w-full max-w-48 rounded-lg border border-border bg-surface-1 px-3 py-2 text-text-primary" />
  </label> : null;
  if (suite === 'v3') {
    if (localDevice?.dmTrustState === 'trusted' && !localDevice.dmPqPublicKey) {
      return <div role="status" aria-label="V3 device setup"
        className="rounded-xl border border-violet-500/30 bg-violet-500/10 p-4 text-sm text-text-primary sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/20 text-violet-200">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <strong className="block text-base font-semibold">Set up this device’s V3 key</strong>
            <p className="mt-1 text-text-secondary">This device needs a V3 key before it can decrypt new messages. Your trusted devices can share the DM key after setup.</p>
          </div>
        </div>
        {stepUpInput}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy || (needsStepUp && !/^\d{6}$/.test(totpCode))}
            onClick={() => void registerV3Key(needsStepUp)}
            className="rounded-lg bg-violet-600 px-4 py-2 font-medium text-white hover:bg-violet-500 disabled:opacity-50">
            {busy ? 'Setting up…' : needsStepUp ? 'Verify and add V3 key' : 'Set up V3 on this device'}
          </button>
          <button type="button" onClick={onOpenAccountSecurity}
            className="rounded-lg border border-border px-4 py-2 text-text-secondary hover:bg-surface-1 hover:text-text-primary">Account &amp; Security</button>
        </div>
        {error && <p role="alert" className="mt-3 text-red-300">{error}</p>}
      </div>;
    }
    if (!verificationPending && !proposalError) return null;
    return <div role="status" className="mx-4 mt-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
      {proposalError || 'V3 is active. This device will verify both upgrade approvals when it receives the older V2 history key.'}
    </div>;
  }
  if (!canInitiateDMV3()) return null;
  const trustedDevices = manifest.devices.filter((device) => device.dmTrustState === 'trusted');
  const readyDevices = trustedDevices.filter((device) => device.dmPublicKey && device.dmPqPublicKey);
  const participantIds = manifest.participantUserIds ?? [...new Set(manifest.devices.map((device) => device.userId))];
  const ready = participantIds.length === 2 && participantIds.every((id) => readyDevices.some((device) => device.userId === id));
  const otherParticipantId = participantIds.length === 2 ? participantIds.find((id) => id !== userId) : undefined;
  const ownAccountReady = readyDevices.some((device) => device.userId === userId);
  const otherAccountReady = readyDevices.some((device) => device.userId === otherParticipantId);
  const readinessMessage = !userId || !participantIds.includes(userId) || !otherParticipantId
    ? 'Both people need at least one trusted V3-ready device to upgrade.'
    : !ownAccountReady && !otherAccountReady
      ? `You and ${otherUsername} each need a trusted V3-ready device to upgrade.`
      : !ownAccountReady
        ? 'Your account needs a trusted V3-ready device to upgrade.'
        : `${otherUsername} needs a trusted V3-ready device to upgrade.`;
  const tooManyDevices = readyDevices.length > MAX_V3_TRUSTED_DEVICES;
  const unready = trustedDevices.filter((device) => !device.dmPublicKey || !device.dmPqPublicKey);
  if (suite === 'v2' && !proposal && dismissed && !tooManyDevices) return null;

  return <div role="status" className="mx-4 mt-2 rounded border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-sm text-text-primary">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <strong>{suite === 'v2' ? 'Upgrade this DM to V3' : 'This new DM will use V3'}</strong>
      <span className="text-text-secondary">Hybrid X25519 + ML-KEM-1024. {suite === 'v2' ? 'Your V2 messages stay readable.' : 'Messages wait until both users have V3-ready devices.'}</span>
    </div>
    {tooManyDevices && <div className="mt-1 text-amber-200">
      V3 cannot start: this DM has {readyDevices.length} V3-ready devices across both people, and V3 supports at most {MAX_V3_TRUSTED_DEVICES}. Remove unused devices in Account &amp; Security, or ask the other person to manage theirs.
      <button type="button" onClick={onOpenAccountSecurity} className="ml-1 underline">Manage devices</button>
    </div>}
    {!localReady && <p className="mt-1 text-amber-200">
      {localDevice?.dmTrustState === 'trusted' ? 'Set up V3 keys on this device before upgrading.' : 'Trust this device before upgrading to V3.'}
      <button type="button" onClick={onOpenAccountSecurity} className="ml-1 underline">Account &amp; Security</button>
    </p>}
    {proposal ? proposalError ? <p className="mt-1 text-amber-200">{proposalError}</p>
      : canAccept ? <div className="mt-2 flex flex-wrap items-center gap-2">
        <span>{otherUsername} proposed V3. Review and accept to switch new messages.</span>
        <button type="button" disabled={busy || tooManyDevices || !localReady} onClick={() => void run(() => acceptDMV3Upgrade(conversationId, proposal.proposalId))}
          className="rounded bg-violet-600 px-3 py-1 text-white disabled:opacity-50">Accept V3 upgrade</button>
      </div>
        : <div className="mt-2 flex flex-wrap items-center gap-2">
          <span>Waiting for {otherUsername} to accept the V3 upgrade. V2 sends can continue until then.</span>
          <button type="button" disabled={busy} onClick={() => void run(() => cancelDMV3Upgrade(conversationId, proposal.proposalId))}
            className="underline disabled:opacity-50">Cancel request</button>
        </div>
      : <div className="mt-2 flex flex-wrap items-center gap-2">
        {!tooManyDevices && ready && unready.length > 0 && <span>After upgrade, {unready.length} older trusted {unready.length === 1 ? 'device' : 'devices'} across both accounts cannot read new V3 messages until updated. They do not block the upgrade.</span>}
        {stepUpInput}
        {localNeedsSetup && <button type="button" disabled={busy || (needsStepUp && !/^\d{6}$/.test(totpCode))}
          onClick={() => void registerV3Key(needsStepUp)}
          className="rounded bg-violet-600 px-3 py-1 text-white disabled:opacity-50">{needsStepUp ? 'Verify and add V3 key' : 'Set up V3 on this device'}</button>}
        {suite === 'v2' && ready && <button type="button" disabled={busy || tooManyDevices || !localReady} onClick={() => void run(() => proposeDMV3Upgrade(conversationId))}
          className="rounded bg-violet-600 px-3 py-1 text-white disabled:opacity-50">Upgrade to V3</button>}
        {suite === 'v2' && !ready && <span>{readinessMessage}</span>}
        {suite === 'v2' && !tooManyDevices && <button type="button" onClick={() => setDismissed(true)} className="text-text-secondary underline">Not now</button>}
      </div>}
    {localNeedsSetup && <p className="mt-1 text-xs text-text-secondary">If setup asks for fresh account verification, verify your authenticator in Account &amp; Security, then retry here.
      <button type="button" onClick={onOpenAccountSecurity} className="ml-1 underline">Open Account &amp; Security</button></p>}
    {error && <p role="alert" className="mt-1 text-red-300">{error}</p>}
  </div>;
}
