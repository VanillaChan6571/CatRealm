import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ActivityIndicator, Image, StyleSheet, TextInput, View } from 'react-native';
import { Pressable, Text } from '@/components';
import { loadRealmChannels } from '@/components/BottomDock';
import { createApi, createAuthenticatedApi } from '@/lib/api';
import { captureAccountSession } from '@/lib/accountSession';
import { useAuthStore } from '@/stores/authStore';
import { getRealmAssertion, useServerStore } from '@/stores/serverStore';
import { useMessageStore } from '@/stores/messageStore';
import { useChannelStore } from '@/stores/channelStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useTheme } from '@/theme';

type ClaimStatus = {
  accountType: 'central' | 'local' | 'bot';
  realmUsername: string;
  centralLinked: boolean;
  localMethod: 'password' | 'totp' | null;
  canClaimLocal: boolean;
  canEnrollLocal: boolean;
  claimDisabledReason?: string;
  renamedLocalAliases?: string[];
};
type TotpEnrollment = { enrollmentId: string; qrCode: string; manualCode: string; expiresAt: number };

function errorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const message = error.response?.data?.error;
    if (typeof message === 'string' && message) return message;
    if (error.response?.status === 404) return 'This Realm needs an update before account claiming is available.';
    if (error.response?.status === 503) return 'Central is temporarily unavailable. Try again when it is reachable.';
  }
  return error instanceof Error ? error.message : 'The request failed. Please try again.';
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function clearRealmIdentityCache(serverId: string): void {
  const realmState = useServerStore.getState();
  const oldChannelIds = (realmState.channels[serverId] ?? []).map((channel) => channel.id);
  for (const channelId of oldChannelIds) useMessageStore.getState().reset(channelId);
  useChannelStore.setState((state) => ({
    activeChannelId: null,
    pinnedByChannel: Object.fromEntries(Object.entries(state.pinnedByChannel).filter(([id]) => !oldChannelIds.includes(id))),
  }));
  usePresenceStore.setState({ allMembers: [], onlineUsers: [] });
  realmState.setChannels(serverId, []);
  realmState.setCategories(serverId, []);
  realmState.setRoles(serverId, []);
  realmState.setOnlineUsers(serverId, []);
}

/** The Account Claim tab. Remount it (by key) when the account or Realm changes. */
export function AccountClaimSection({ serverId }: { serverId: string | undefined }) {
  const theme = useTheme();
  const server = useServerStore((state) => state.servers.find((entry) => entry.id === serverId));
  const refreshRealmToken = useServerStore((state) => state.refreshCentralRealmToken);
  const authUser = useAuthStore((state) => state.user);
  const authToken = useAuthStore((state) => state.token);
  const isCentral = authUser?.accountType === 'central';
  const realmToken = isCentral ? server?.token : authToken;
  const [status, setStatus] = useState<ClaimStatus | null>(null);
  const [totpAvailable, setTotpAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reconnectNeeded, setReconnectNeeded] = useState(false);
  const [reload, setReload] = useState(0);
  const [centralCode, setCentralCode] = useState('');
  const [stepUpValidUntil, setStepUpValidUntil] = useState(0);
  const [claimUsername, setClaimUsername] = useState('');
  const [claimMethod, setClaimMethod] = useState<'password' | 'totp'>('password');
  const [claimCredential, setClaimCredential] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [localCode, setLocalCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [savedRecoveryCodes, setSavedRecoveryCodes] = useState(false);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (reconnectNeeded) { setLoading(false); return; }
      if (!server) {
        if (!cancelled) { setError('Realm not found. Open it from your server list.'); setLoading(false); }
        return;
      }
      setLoading(true);
      setError(null);
      try {
        let token = realmToken;
        if (!token && isCentral && !reconnectNeeded) token = await refreshRealmToken(server.id) ?? '';
        if (!token) throw new Error('Sign in to this Realm before opening account claim.');
        const api = createApi(server.url, token);
        const [claimResponse, serverResponse] = await Promise.all([
          api.get<ClaimStatus>('/api/auth/account-claim'),
          api.get<{ accountClaimTotpAuth?: boolean }>('/api/server'),
        ]);
        if (!cancelled) {
          setStatus(claimResponse.data);
          setTotpAvailable(serverResponse.data?.accountClaimTotpAuth === true);
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [server, realmToken, isCentral, refreshRealmToken, reconnectNeeded, reload]);

  const freshClaimAssertion = async (): Promise<string> => {
    if (!server || !isCentral) throw new Error('Sign in with Central to manage account claiming.');
    const session = captureAccountSession();
    if (Date.now() >= stepUpValidUntil - 15_000) {
      if (!/^\d{6}$/.test(centralCode.trim())) throw new Error('Enter your six-digit Central authenticator code.');
      await createAuthenticatedApi().post('/api/security/step-up', { totpCode: centralCode.trim() });
      setStepUpValidUntil(Date.now() + 300_000);
      setCentralCode('');
    }
    if (!mountedRef.current || !session.isCurrent()) throw new Error('Your account or Realm changed. Open account claim again.');
    const assertion = await getRealmAssertion(server.url, 'account_claim');
    if (!mountedRef.current || !session.isCurrent()) throw new Error('Your account or Realm changed. Open account claim again.');
    return assertion;
  };

  const runMutation = async (mutation: (assertion: string, token: string) => Promise<void>) => {
    if (!server || !realmToken || busy) return;
    const session = captureAccountSession();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const assertion = await freshClaimAssertion();
      if (!mountedRef.current || !session.isCurrent() || useServerStore.getState().byId(server.id)?.url !== server.url) {
        throw new Error('Your account or Realm changed. Open account claim again.');
      }
      await mutation(assertion, realmToken);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) setStepUpValidUntil(0);
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const claimLocalAccount = () => {
    if (!/^[a-zA-Z0-9_]{4,32}$/.test(claimUsername.trim()) || !claimCredential) {
      setError('Enter the existing local username and its password or authenticator code.');
      return;
    }
    void runMutation(async (assertion, token) => {
      if (!server) return;
      await createApi(server.url, token).post('/api/auth/account-claim/claim-local', {
        token: assertion, username: claimUsername.trim(), method: claimMethod,
        ...(claimMethod === 'password' ? { password: claimCredential } : { code: claimCredential.trim() }),
      });
      setClaimCredential('');
      setStatus(null);
      clearRealmIdentityCache(server.id);
      const refreshed = await refreshRealmToken(server.id);
      if (!refreshed) {
        useServerStore.setState((state) => ({
          servers: state.servers.map((entry) => entry.id === server.id ? { ...entry, token: '' } : entry),
          rawSyncedServers: state.rawSyncedServers.map((entry) => entry.url.replace(/\/+$/, '') === server.url.replace(/\/+$/, '')
            ? { ...entry, token: '' } : entry),
        }));
        setReconnectNeeded(true);
        setNotice('Local account claimed. Your Realm history and roles are preserved.');
        throw new Error('Could not reconnect to the claimed account. Use Retry Realm connection below.');
      }
      const currentServer = useServerStore.getState().byId(server.id);
      if (currentServer) void loadRealmChannels(currentServer);
      setReconnectNeeded(false);
      setNotice('Local account claimed. Your Realm history and roles now belong to your Central identity.');
      setReload((value) => value + 1);
    });
  };

  const enrollPassword = () => {
    if (Array.from(password).length < 15 || utf8ByteLength(password) > 72 || password !== passwordConfirm) {
      setError('Use a matching password of at least 15 characters and at most 72 UTF-8 bytes.');
      return;
    }
    void runMutation(async (assertion, token) => {
      if (!server) return;
      await createApi(server.url, token).post('/api/auth/account-claim/password', { token: assertion, password });
      setPassword('');
      setPasswordConfirm('');
      setNotice('Realm-local password sign-in is ready. Keep this password separate from your Central account.');
      setReload((value) => value + 1);
    });
  };

  const retryRealmConnection = async () => {
    if (!server || busy) return;
    setBusy(true);
    setError(null);
    const refreshed = await refreshRealmToken(server.id);
    if (refreshed) {
      const currentServer = useServerStore.getState().byId(server.id);
      if (currentServer) void loadRealmChannels(currentServer);
      setReconnectNeeded(false);
      setReload((value) => value + 1);
    } else {
      setError('Realm reconnection is still unavailable. Try again when Central and this Realm are reachable.');
    }
    setBusy(false);
  };

  const startTotp = () => {
    void runMutation(async (assertion, token) => {
      if (!server) return;
      const response = await createApi(server.url, token).post<TotpEnrollment>('/api/auth/account-claim/totp/start', { token: assertion });
      setEnrollment(response.data);
      setLocalCode('');
    });
  };

  const confirmTotp = () => {
    if (!enrollment || !/^\d{6}$/.test(localCode)) {
      setError('Enter the six-digit code from the new Realm authenticator entry.');
      return;
    }
    void runMutation(async (assertion, token) => {
      if (!server) return;
      const response = await createApi(server.url, token).post<{ recoveryCodes: string[] }>('/api/auth/account-claim/totp/confirm', {
        token: assertion, enrollmentId: enrollment.enrollmentId, code: localCode,
      });
      setEnrollment(null);
      setLocalCode('');
      setRecoveryCodes(response.data.recoveryCodes);
      setSavedRecoveryCodes(false);
      setNotice('Realm-local authenticator sign-in is ready. Save your recovery codes before leaving.');
      setReload((value) => value + 1);
    });
  };

  const fieldStyle = [styles.input, { backgroundColor: theme.colors.bgElev2, color: theme.colors.text, borderColor: theme.colors.lineSoft }];
  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];
  const actionStyle = [styles.button, { backgroundColor: theme.colors.accent, opacity: busy ? 0.55 : 1 }];

  return (
    <View style={styles.body}>
      {loading ? <ActivityIndicator color={theme.colors.accent} /> : null}
      {error ? <Text accessibilityRole="alert" variant="bodySmall" color={theme.colors.danger}>{error}</Text> : null}
      {notice ? <Text accessibilityRole="alert" variant="bodySmall" color={theme.colors.online}>{notice}</Text> : null}
      {reconnectNeeded ? <Pressable haptic disabled={busy} onPress={() => void retryRealmConnection()}
        style={[styles.button, { backgroundColor: theme.colors.accent, opacity: busy ? 0.55 : 1 }]}>
        <Text variant="body" color={theme.colors.textOnAccent}>Retry Realm connection</Text>
      </Pressable> : null}
      {!loading && status ? <>
        <View style={cardStyle}>
          <Text variant="subtitle">Current Realm identity</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>Realm username: {status.realmUsername}</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>
            {status.centralLinked ? 'Connected to Central' : 'Realm-local account'}
            {status.localMethod ? ' · Local sign-in: ' + (status.localMethod === 'totp' ? 'authenticator' : 'password') : ' · No local sign-in method'}
          </Text>
          {!isCentral && !status.centralLinked ? <Text variant="bodySmall" color={theme.colors.text2}>
            To claim this account, sign into Central, reopen this Realm, then prove ownership with this local password or authenticator code.
          </Text> : null}
          {!isCentral && status.centralLinked ? <Text variant="bodySmall" color={theme.colors.text2}>
            You are signed in with this Realm's local fallback. Switch to your Central session, then reopen Account Claim to manage this account's claim and local sign-in method.
          </Text> : null}
        </View>
        {isCentral && (status.canClaimLocal || status.canEnrollLocal) ? <View style={cardStyle}>
          <Text variant="subtitle">Verify with Central</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>Enter your Central authenticator code before changing this Realm account. Verification lasts five minutes.</Text>
          <TextInput value={centralCode} onChangeText={(value) => setCentralCode(value.replace(/\D/g, '').slice(0, 6))}
            placeholder="Central six-digit code" placeholderTextColor={theme.colors.text3} accessibilityLabel="Central authenticator code"
            keyboardType="number-pad" maxLength={6} style={fieldStyle} />
          {stepUpValidUntil > Date.now() ? <Text variant="caption" color={theme.colors.online}>Central code verified. Realm claim will be checked when you submit.</Text> : null}
        </View> : null}
        {status.canClaimLocal ? <View style={cardStyle}>
          <Text variant="subtitle">Claim an existing local account</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>Prove you own that account with its current Realm password or authenticator code. Its history and roles will be kept.</Text>
          {status.renamedLocalAliases?.length ? <View style={{ gap: 6 }}>
            <Text variant="bodySmall" color={theme.colors.text2}>
              A local account using your Central username was renamed. Select its new Realm username if it is yours:
            </Text>
            {status.renamedLocalAliases.map((alias) => <Pressable key={alias} haptic onPress={() => setClaimUsername(alias)}
              accessibilityLabel={`Use renamed local username ${alias}`}>
              <Text variant="bodySmall" color={theme.colors.accent}>@{alias}</Text>
            </Pressable>)}
          </View> : null}
          <TextInput value={claimUsername} onChangeText={setClaimUsername} placeholder="Local username" placeholderTextColor={theme.colors.text3}
            accessibilityLabel="Existing local username" autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
          <View style={styles.row}>
            <Pressable haptic onPress={() => { setClaimMethod('password'); setClaimCredential(''); }} style={[styles.method, { backgroundColor: claimMethod === 'password' ? theme.colors.accent : theme.colors.bgElev2 }]}>
              <Text variant="bodySmall" color={claimMethod === 'password' ? theme.colors.textOnAccent : theme.colors.text2}>Password</Text>
            </Pressable>
            <Pressable haptic onPress={() => { setClaimMethod('totp'); setClaimCredential(''); }} style={[styles.method, { backgroundColor: claimMethod === 'totp' ? theme.colors.accent : theme.colors.bgElev2 }]}>
              <Text variant="bodySmall" color={claimMethod === 'totp' ? theme.colors.textOnAccent : theme.colors.text2}>Authenticator</Text>
            </Pressable>
          </View>
          <TextInput value={claimCredential} onChangeText={setClaimCredential}
            placeholder={claimMethod === 'password' ? 'Current local password' : 'Local code or recovery code'}
            placeholderTextColor={theme.colors.text3} accessibilityLabel="Existing local account credential"
            secureTextEntry={claimMethod === 'password'} autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
          <Pressable haptic disabled={busy} onPress={claimLocalAccount} style={actionStyle}>
            <Text variant="body" color={theme.colors.textOnAccent}>Claim local account</Text>
          </Pressable>
        </View> : status.claimDisabledReason ? <View style={cardStyle}>
          <Text variant="bodySmall" color={theme.colors.text2}>{status.claimDisabledReason}</Text>
        </View> : null}
        {status.canEnrollLocal && !recoveryCodes ? <View style={cardStyle}>
          <Text variant="subtitle">Realm-local sign-in</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>Set a fallback sign-in for this Realm. Changing methods replaces the previous local method.</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>Password</Text>
          <TextInput value={password} onChangeText={setPassword} placeholder="At least 15 characters" placeholderTextColor={theme.colors.text3}
            accessibilityLabel="New Realm-local password" secureTextEntry textContentType="newPassword" autoComplete="new-password" style={fieldStyle} />
          <TextInput value={passwordConfirm} onChangeText={setPasswordConfirm} placeholder="Confirm password" placeholderTextColor={theme.colors.text3}
            accessibilityLabel="Confirm Realm-local password" secureTextEntry textContentType="newPassword" autoComplete="new-password" style={fieldStyle} />
          <Pressable haptic disabled={busy} onPress={enrollPassword} style={actionStyle}>
            <Text variant="body" color={theme.colors.textOnAccent}>Set Realm password</Text>
          </Pressable>
          {totpAvailable ? <View style={styles.subsection}>
            <Text variant="bodySmall" color={theme.colors.text2}>Authenticator instead of password</Text>
            {enrollment ? <>
              <Text variant="bodySmall" color={theme.colors.text2}>Scan this Realm-specific QR code, then enter its six-digit code.</Text>
              <Image source={{ uri: enrollment.qrCode }} style={styles.qrCode} />
              <Text variant="caption" color={theme.colors.text3}>Manual setup key</Text>
              <Text variant="mono" selectable style={fieldStyle}>{enrollment.manualCode}</Text>
              <TextInput value={localCode} onChangeText={(value) => setLocalCode(value.replace(/\D/g, '').slice(0, 6))}
                placeholder="New Realm authenticator code" placeholderTextColor={theme.colors.text3}
                accessibilityLabel="New Realm authenticator code" keyboardType="number-pad" maxLength={6} style={fieldStyle} />
              <Pressable haptic disabled={busy} onPress={confirmTotp} style={actionStyle}>
                <Text variant="body" color={theme.colors.textOnAccent}>Confirm Realm authenticator</Text>
              </Pressable>
              <Pressable onPress={() => { setEnrollment(null); setLocalCode(''); }}><Text variant="caption" color={theme.colors.text3}>Cancel setup</Text></Pressable>
            </> : <Pressable haptic disabled={busy} onPress={startTotp} style={actionStyle}>
              <Text variant="body" color={theme.colors.textOnAccent}>Set up Realm authenticator</Text>
            </Pressable>}
          </View> : <Text variant="caption" color={theme.colors.text3}>Authenticator setup requires a supported HTTPS Realm.</Text>}
        </View> : null}
        {recoveryCodes ? <View style={cardStyle}>
          <Text variant="subtitle">Save your recovery codes</Text>
          <Text variant="bodySmall" color={theme.colors.text2}>These one-time codes will not be shown again. Store them somewhere secure before leaving this screen.</Text>
          <Text variant="mono" selectable style={fieldStyle}>{recoveryCodes.join('\n')}</Text>
          <Pressable onPress={() => setSavedRecoveryCodes(!savedRecoveryCodes)}>
            <Text variant="bodySmall" color={theme.colors.text}>{savedRecoveryCodes ? '☑' : '☐'} I saved my recovery codes</Text>
          </Pressable>
          <Pressable haptic disabled={!savedRecoveryCodes} onPress={() => setRecoveryCodes(null)}
            style={[styles.button, { backgroundColor: theme.colors.accent, opacity: savedRecoveryCodes ? 1 : 0.5 }]}>
            <Text variant="body" color={theme.colors.textOnAccent}>Done</Text>
          </Pressable>
        </View> : null}
      </> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 12 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  button: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  row: { flexDirection: 'row', gap: 8 },
  method: { flex: 1, padding: 12, borderRadius: 10, alignItems: 'center' },
  subsection: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#6666', paddingTop: 14, gap: 12 },
  qrCode: { width: 192, height: 192, alignSelf: 'center' },
});
