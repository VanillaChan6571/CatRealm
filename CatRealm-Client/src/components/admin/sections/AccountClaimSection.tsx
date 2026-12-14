import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { api, createApi } from '../../../lib/api';
import { createAuthenticatedApi } from '../../../lib/authApi';
import { resolveHttpRealm } from '../../../lib/httpRealmGateway';
import { apiErrorMessage } from '../../../lib/apiErrors';
import { useAuthStore } from '../../../stores/authStore';
import { reconnectClaimedRealm, useServerStore } from '../../../stores/serverStore';
import { QrCodeDisplay } from '../../auth/QrCodeDisplay';
import { decodeToken } from '../../../utils/token';

type LocalMethod = 'password' | 'totp';
type ClaimStatus = {
  accountType: 'central' | 'local';
  realmUsername: string;
  centralLinked: boolean;
  localMethod: LocalMethod | null;
  canClaimLocal: boolean;
  canEnrollLocal: boolean;
  claimDisabledReason?: string | null;
  renamedLocalAliases?: string[];
};
type TotpEnrollment = { enrollmentId: string; qrCode: string; manualCode: string; expiresAt?: number };

const inputClass = 'w-full rounded-lg border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500';
const primaryClass = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryClass = 'rounded-lg border border-gray-600 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-700/50 disabled:opacity-50';

function validPassword(password: string) {
  return Array.from(password).length >= 15 && new TextEncoder().encode(password).length <= 72;
}

export function AccountClaimSection() {
  const accountId = useAuthStore((s) => s.user?.id);
  const activeServerUrl = useServerStore((s) => s.activeServerUrl);
  // The selected Realm is part of this form's identity. Remount immediately on
  // selection changes so a previous Realm's credential cannot be submitted.
  return <AccountClaimContent key={`${accountId ?? ''}|${activeServerUrl ?? ''}`} activeServerUrl={activeServerUrl} />;
}

function AccountClaimContent({ activeServerUrl }: { activeServerUrl: string | null }) {
  const account = useAuthStore((s) => s.user);
  const realmInfo = useAuthStore((s) => s.serverInfo);
  const requestRef = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<ClaimStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [reconnectRequired, setReconnectRequired] = useState(false);
  const [centralCode, setCentralCode] = useState('');
  const [stepUpUntil, setStepUpUntil] = useState(0);
  const [claimUsername, setClaimUsername] = useState('');
  const [claimMethod, setClaimMethod] = useState<LocalMethod>('password');
  const [claimCredential, setClaimCredential] = useState('');
  const [enrollMethod, setEnrollMethod] = useState<LocalMethod>('password');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [realmTotpCode, setRealmTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [savedRecoveryCodes, setSavedRecoveryCodes] = useState(false);

  const isCurrent = () => {
    const request = requestRef.current;
    return !!request && !request.signal.aborted
      && useServerStore.getState().activeServerUrl === activeServerUrl
      && useAuthStore.getState().user?.id === account?.id;
  };

  const loadStatus = async () => {
    const request = requestRef.current;
    if (!request || !isCurrent()) throw new Error('The active Realm or account changed.');
    const result = await api.get('/api/auth/account-claim', request.signal) as ClaimStatus;
    if (!isCurrent()) throw new Error('The active Realm or account changed.');
    setStatus(result);
    if (result.localMethod) setEnrollMethod(result.localMethod);
  };

  useEffect(() => {
    let active = true;
    const request = new AbortController();
    requestRef.current = request;
    api.get('/api/auth/account-claim', request.signal).then((result) => {
      if (!active) return;
      const next = result as ClaimStatus;
      setStatus(next);
      if (next.localMethod) setEnrollMethod(next.localMethod);
    }).catch((cause) => {
      if (active) setError(apiErrorMessage(cause, 'Could not load account claim status.'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      request.abort();
      if (requestRef.current === request) requestRef.current = null;
    };
  }, [activeServerUrl, account?.id]);

  async function claimMutation<T>(path: string, data: Record<string, unknown>): Promise<T> {
    const request = requestRef.current;
    if (!request || !isCurrent() || !activeServerUrl || account?.accountType !== 'central') {
      throw new Error('Sign in with Central and open this Realm first.');
    }
    const entry = useServerStore.getState().servers.find((server) => server.url === activeServerUrl);
    if (!entry?.token) throw new Error('Reconnect to this Realm before changing local sign-in.');
    const audience = activeServerUrl.startsWith('http://')
      ? (await resolveHttpRealm(activeServerUrl)).gatewayOrigin
      : new URL(activeServerUrl).origin;
    if (!isCurrent()) throw new Error('The active Realm or account changed.');
    const url = new URL(audience);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Account claiming requires a public HTTPS Realm address or verified gateway.');
    }
    const central = createAuthenticatedApi();
    if (Date.now() >= stepUpUntil) {
      const code = centralCode.trim();
      if (!/^\d{6}$/.test(code)) throw new Error('Enter your current six-digit Central authenticator code.');
      const stepped = await central.post('/api/security/step-up', { totpCode: code }, { signal: request.signal });
      if (!isCurrent()) throw new Error('The active Realm or account changed.');
      const expiresIn = Number(stepped.data?.expiresIn) || 300;
      setStepUpUntil(Date.now() + Math.max(0, expiresIn - 10) * 1000);
      setCentralCode('');
    }
    const assertion = await central.post('/api/login/realm-assertion', { serverUrl: url.origin, purpose: 'account_claim' }, { signal: request.signal });
    if (!isCurrent()) throw new Error('The active Realm or account changed.');
    if (typeof assertion.data?.token !== 'string' || assertion.data.audience !== url.origin) {
      throw new Error('Central did not return a valid account claim assertion.');
    }
    // The Realm verifies the signature; these checks provide a useful error before mutation.
    const payload = decodeToken(assertion.data.token);
    if (payload?.type !== 'realm_assertion') {
      throw new Error('Central returned an invalid Realm assertion. Update Central and try again.');
    }
    if (payload.purpose !== 'account_claim') {
      throw new Error('Central did not issue an account-claim assertion. Update Central and try again.');
    }
    if (payload.aud !== url.origin) {
      throw new Error('Central issued an assertion for a different Realm address. Reconnect this Realm and check its public URL.');
    }
    const response = await createApi(url.origin, entry.token).post(path, { ...data, token: assertion.data.token }, { signal: request.signal });
    if (!isCurrent()) throw new Error('The active Realm or account changed.');
    return response.data as T;
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try { await action(); }
    catch (cause) {
      if (axios.isAxiosError<{ code?: string }>(cause)
        && cause.response?.status === 403 && cause.response.data?.code === 'STEP_UP_REQUIRED') {
        setStepUpUntil(0);
      }
      if (isCurrent()) setError(apiErrorMessage(cause, cause instanceof Error ? cause.message : 'Account claim failed.'));
    }
    finally { if (isCurrent()) setBusy(false); }
  }

  const claimLocal = () => run(async () => {
    if (!claimUsername.trim() || !claimCredential.trim()) throw new Error('Enter the existing local username and its credential.');
    const result = await claimMutation<{ success: boolean; reloginRequired: boolean; username: string }>('/api/auth/account-claim/claim-local', {
      username: claimUsername.trim(), method: claimMethod,
      ...(claimMethod === 'password' ? { password: claimCredential } : { code: claimCredential.trim() }),
    });
    const claimedUsername = result.username;
    setClaimCredential('');
    setCentralCode('');
    setStepUpUntil(0);
    setReconnectRequired(true);
    try {
      await reconnectClaimedRealm(activeServerUrl!);
      if (!isCurrent()) return;
      setReconnectRequired(false);
      setStatus(null);
      await loadStatus().catch(() => {});
      setSuccess(`Account claimed. Your Realm username is ${claimedUsername}. Your local account history and roles are preserved.`);
    } catch {
      if (!isCurrent()) return;
      useServerStore.getState().goHome();
      setSuccess(`Account claimed. Your Realm username is ${claimedUsername}. Reconnect to load your preserved local account and history.`);
    }
  });

  const enrollPassword = () => run(async () => {
    if (!validPassword(password)) throw new Error('Password must be at least 15 characters and at most 72 UTF-8 bytes.');
    if (password !== confirmPassword) throw new Error('Passwords do not match.');
    await claimMutation('/api/auth/account-claim/password', { password });
    setPassword('');
    setConfirmPassword('');
    await loadStatus();
    setSuccess('Realm-local password saved. You can use it to sign in to this Realm directly.');
  });

  const startTotp = () => run(async () => {
    const result = await claimMutation<TotpEnrollment>('/api/auth/account-claim/totp/start', {});
    setEnrollment(result);
    setRealmTotpCode('');
    setSuccess(null);
  });

  const confirmTotp = () => run(async () => {
    if (!/^\d{6}$/.test(realmTotpCode)) throw new Error('Enter the six-digit code from the new Realm authenticator entry.');
    if (!enrollment) throw new Error('Start Realm authenticator setup first.');
    const result = await claimMutation<{ recoveryCodes: string[] }>('/api/auth/account-claim/totp/confirm', {
      enrollmentId: enrollment.enrollmentId, code: realmTotpCode,
    });
    setEnrollment(null);
    setRealmTotpCode('');
    setRecoveryCodes(result.recoveryCodes);
    setSavedRecoveryCodes(false);
    await loadStatus();
    setSuccess('Realm-local authenticator sign-in is ready. Save the recovery codes below.');
  });

  if (loading) return <p className="text-sm text-gray-400">Loading account claim status…</p>;

  return <div className="max-w-3xl space-y-6">
    <div>
      <h2 className="text-xl font-bold text-gray-100">Account Claim</h2>
      <p className="mt-2 text-sm text-gray-400">Link an existing Realm-local account to your Central identity, or add a local sign-in method for this Realm. Local credentials stay with this Realm.</p>
    </div>
    {error && <p role="alert" className="rounded-lg border border-red-600/50 bg-red-950/30 p-3 text-sm text-red-300">{error}</p>}
    {success && <p role="status" className="rounded-lg border border-green-600/50 bg-green-950/30 p-3 text-sm text-green-300">{success}</p>}
    {reconnectRequired && <div className="rounded-lg border border-blue-600/40 bg-blue-950/20 p-4">
      <p className="text-sm text-gray-300">Your Central sign-in is still active. Reloading reconnects to this Realm with the claimed account.</p>
      <button className={`${primaryClass} mt-3`} type="button" onClick={() => window.location.reload()}>Reconnect now</button>
    </div>}
    {!status && <p className="text-sm text-gray-400">Account claim status is unavailable on this Realm.</p>}
    {status?.accountType === 'local' && <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-4 space-y-2">
      <p className="font-medium text-gray-100">This is a Realm-local account</p>
      <p className="text-sm text-gray-300">Realm username: <code className="select-all">{status.realmUsername}</code></p>
      <p className="text-sm text-gray-400">To claim it with Central, sign in to Central, connect this Realm, and return here. You will need this local account’s password or authenticator code to prove ownership.</p>
    </div>}
    {status?.accountType === 'central' && account?.accountType !== 'central' && <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-4 space-y-2">
      <p className="font-medium text-gray-100">Signed in with Realm-local fallback</p>
      <p className="text-sm text-gray-300">Realm username: <code className="select-all">{status.realmUsername}</code></p>
      <p className="text-sm text-gray-300">Local sign-in method: {status.localMethod === 'totp' ? 'authenticator code' : status.localMethod || 'none'}</p>
      <p className="text-sm text-gray-400">Sign in through Central to claim another local account or change this Realm’s local credentials.</p>
    </div>}
    {status?.accountType === 'central' && account?.accountType === 'central' && !reconnectRequired && <>
      <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-4 space-y-3">
        <div className="flex items-start gap-2"><ShieldCheck className="mt-0.5 h-5 w-5 text-blue-400" /><div>
          <p className="font-medium text-gray-100">Central verification</p>
          <p className="text-sm text-gray-400">Enter your current Central authenticator code to approve a change. It is separate from any Realm-local code you set up below.</p>
        </div></div>
        <label className="block text-sm text-gray-300">Central six-digit code
          <input className={`${inputClass} mt-1`} value={centralCode} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            onChange={(event) => setCentralCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Required before your next change" />
        </label>
        {stepUpUntil > 0 && <p className="text-xs text-green-400">Central verification lasts five minutes. Enter a new code if it expires before your next change.</p>}
      </div>

      <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-4 space-y-4">
        <div className="flex items-start gap-2"><KeyRound className="mt-0.5 h-5 w-5 text-blue-400" /><div>
          <p className="font-medium text-gray-100">Claim an existing local account</p>
          <p className="text-sm text-gray-400">Prove you own the local account. A successful claim keeps that account’s Realm history and roles.</p>
        </div></div>
        {!!status.renamedLocalAliases?.length && <div className="rounded-lg border border-blue-600/40 bg-blue-950/20 p-3 space-y-2">
          <p className="text-sm text-gray-200">Your Central username now belongs to your Central account on this Realm. Local account{status.renamedLocalAliases.length === 1 ? '' : 's'} that previously used it can be claimed under {status.renamedLocalAliases.length === 1 ? 'this name' : 'these names'}:</p>
          <div className="flex flex-wrap gap-2">{status.renamedLocalAliases.map((alias) => <button key={alias} type="button"
            onClick={() => setClaimUsername(alias)} className="rounded border border-blue-500/50 px-2 py-1 text-sm text-blue-200 hover:bg-blue-900/40"
            title={`Use ${alias} as the local account username`}><code>{alias}</code></button>)}</div>
          <p className="text-xs text-gray-400">Select the local name to fill the claim form. You still need that account’s local password or authenticator code.</p>
        </div>}
        {status.canClaimLocal ? <>
          <label className="block text-sm text-gray-300">Local username
            <input className={`${inputClass} mt-1`} value={claimUsername} autoComplete="username" maxLength={32}
              onChange={(event) => setClaimUsername(event.target.value)} />
          </label>
          <div className="flex gap-2" role="group" aria-label="Existing local sign-in method">
            {(['password', 'totp'] as const).map((choice) => <button key={choice} type="button" aria-pressed={claimMethod === choice}
              disabled={choice === 'totp' && !realmInfo?.accountClaimTotpAuth}
              onClick={() => { setClaimMethod(choice); setClaimCredential(''); }}
              className={`${secondaryClass} ${claimMethod === choice ? 'border-blue-500 text-white' : ''}`}>{choice === 'password' ? 'Password' : 'Authenticator code'}</button>)}
          </div>
          {!realmInfo?.accountClaimTotpAuth && <p className="text-xs text-gray-400">Claiming a local authenticator account requires a direct HTTPS Realm connection.</p>}
          <label className="block text-sm text-gray-300">{claimMethod === 'password' ? 'Local password' : 'Local authenticator or recovery code'}
            <input className={`${inputClass} mt-1`} type={claimMethod === 'password' ? 'password' : 'text'}
              autoComplete={claimMethod === 'password' ? 'current-password' : 'one-time-code'} value={claimCredential}
              onChange={(event) => setClaimCredential(event.target.value)} />
          </label>
          <button type="button" className={primaryClass} disabled={busy || !claimUsername.trim() || !claimCredential.trim()} onClick={claimLocal}>
            {busy ? 'Verifying…' : 'Claim local account'}
          </button>
        </> : <p className="text-sm text-amber-300">{status.claimDisabledReason || 'This Central-linked Realm account already has activity that cannot be merged safely. You can still set up a local sign-in below.'}</p>}
      </div>

      {status.canEnrollLocal && <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-4 space-y-4">
        <div>
          <p className="font-medium text-gray-100">{status.localMethod ? 'Change Realm-local sign-in' : 'Set up Realm-local sign-in'}</p>
          <p className="mt-1 text-sm text-gray-300">Use <code className="select-all">{status.realmUsername}</code> as your username when signing in directly to this Realm.</p>
          <p className="mt-1 text-sm text-gray-400">{status.localMethod
            ? `Current method: ${status.localMethod === 'password' ? 'password' : 'authenticator code'}. Choosing another method replaces it.`
            : 'Use a local credential to sign in directly when Central is unavailable.'}</p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Realm-local sign-in method">
          {(['password', 'totp'] as const).map((choice) => <button key={choice} type="button" aria-pressed={enrollMethod === choice}
            disabled={choice === 'totp' && !realmInfo?.accountClaimTotpAuth}
            onClick={() => { setEnrollMethod(choice); setEnrollment(null); setRealmTotpCode(''); }}
            className={`${secondaryClass} ${enrollMethod === choice ? 'border-blue-500 text-white' : ''}`}>{choice === 'password' ? 'Password' : 'Authenticator code'}</button>)}
        </div>
        {!realmInfo?.accountClaimTotpAuth && <p className="text-xs text-gray-400">Realm-local authenticator setup requires a direct HTTPS Realm connection.</p>}
        {enrollMethod === 'password' ? <>
          <label className="block text-sm text-gray-300">New Realm-local password
            <input className={`${inputClass} mt-1`} type="password" autoComplete="new-password" value={password}
              onChange={(event) => setPassword(event.target.value)} />
          </label>
          <label className="block text-sm text-gray-300">Confirm password
            <input className={`${inputClass} mt-1`} type="password" autoComplete="new-password" value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)} />
          </label>
          <p className="text-xs text-gray-400">At least 15 characters and at most 72 UTF-8 bytes.</p>
          <button type="button" className={primaryClass} disabled={busy || !password || !confirmPassword} onClick={enrollPassword}>
            {busy ? 'Saving…' : 'Save Realm-local password'}
          </button>
        </> : !enrollment ? <button type="button" className={primaryClass} disabled={busy || !realmInfo?.accountClaimTotpAuth} onClick={startTotp}>
          {busy ? 'Starting…' : 'Set up Realm authenticator'}
        </button> : <div className="space-y-4">
          <p className="text-sm text-gray-300">Scan this Realm-specific QR code, then enter a code from the new entry. Your Central authenticator entry is separate.</p>
          <QrCodeDisplay qrCode={enrollment.qrCode} manualCode={enrollment.manualCode} />
          <label className="block text-sm text-gray-300">New Realm authenticator code
            <input className={`${inputClass} mt-1`} value={realmTotpCode} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              onChange={(event) => setRealmTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
          </label>
          <div className="flex gap-2">
            <button type="button" className={secondaryClass} onClick={() => { setEnrollment(null); setRealmTotpCode(''); }}>Cancel</button>
            <button type="button" className={primaryClass} disabled={busy || realmTotpCode.length !== 6} onClick={confirmTotp}>
              {busy ? 'Confirming…' : 'Confirm Realm code'}
            </button>
          </div>
        </div>}
      </div>}
      {recoveryCodes && <div className="rounded-lg border border-amber-500/40 bg-amber-950/20 p-4 space-y-3">
        <p className="font-medium text-gray-100">Save your one-time Realm recovery codes</p>
        <p className="text-sm text-gray-300">These will not be shown again. Keep them somewhere private before leaving this tab.</p>
        <div className="grid grid-cols-2 gap-2 rounded-lg bg-gray-950 p-3">{recoveryCodes.map((code) => <code key={code} className="break-all text-xs text-gray-100 select-all">{code}</code>)}</div>
        <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={savedRecoveryCodes} onChange={(event) => setSavedRecoveryCodes(event.target.checked)} />I saved my recovery codes</label>
        <button type="button" className={secondaryClass} disabled={!savedRecoveryCodes} onClick={() => setRecoveryCodes(null)}>Done</button>
      </div>}
    </>}
  </div>;
}
