import { useCallback, useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Pressable, Text } from '@/components';
import { useTheme } from '@/theme';
import { getLocalDeviceId, registerCurrentDevice } from '@/lib/deviceIdentity';
import {
  acceptV3Upgrade, cancelV3Upgrade, fetchDMKeyManifest, fetchV3UpgradeProposal,
  proposeV3Upgrade, type DMKeyManifest, type DMV3UpgradeProposal,
} from '@/lib/dmKeyStore';
import { useAuthStore } from '@/stores/authStore';
import { AUTH_BASE, createAuthenticatedApi } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import { oneTimeCodeKeyboardType } from '@/hooks/useDeviceLayout';
import { canInitiateDMV3 } from '@/lib/dmV3Initiation';
import { captureAccountSession } from '@/lib/accountSession';

function responseCode(cause: unknown): string | null {
  const code = (cause as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  return typeof code === 'string' ? code : null;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (responseCode(cause) === 'DEVICE_PROOF_REQUIRED') {
    return 'This session is not bound to the saved device. Keep this app’s data and review the device in Account Security.';
  }
  const serverError = (cause as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof serverError === 'string' && serverError ? serverError : cause instanceof Error ? cause.message : fallback;
}

const dismissedSuggestions = new Set<string>();
const MAX_V3_TRUSTED_DEVICES = 32;

export function DMV3UpgradeBanner({ conversationId, onChanged, onOpenAccountSecurity }: {
  conversationId: string;
  onChanged: () => void;
  onOpenAccountSecurity: () => void;
}) {
  const theme = useTheme();
  const userId = useAuthStore((state) => state.user?.id);
  const [manifest, setManifest] = useState<DMKeyManifest | null>(null);
  const [proposal, setProposal] = useState<DMV3UpgradeProposal | null>(null);
  const [localDeviceId, setLocalDeviceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsStepUp, setNeedsStepUp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const dismissalKey = `${userId ?? ''}:${conversationId}`;
  const refreshIdRef = useRef(0);
  const scopeRef = useRef({ conversationId, userId });
  scopeRef.current = { conversationId, userId };
  const invalidateRefresh = useCallback(() => { refreshIdRef.current++; }, []);

  const refresh = useCallback(async () => {
    const refreshId = ++refreshIdRef.current;
    const session = captureAccountSession();
    const [nextManifest, nextProposal, deviceId] = await Promise.all([
      fetchDMKeyManifest(conversationId), fetchV3UpgradeProposal(conversationId), getLocalDeviceId(),
    ]);
    if (refreshId !== refreshIdRef.current || !session.isCurrent()
      || scopeRef.current.conversationId !== conversationId || scopeRef.current.userId !== userId) return;
    setManifest(nextManifest);
    setProposal(nextProposal);
    setLocalDeviceId(deviceId);
  }, [conversationId, userId]);

  useEffect(() => {
    let alive = true;
    invalidateRefresh();
    setManifest(null);
    setProposal(null);
    setError(null);
    setNeedsStepUp(false);
    setTotpCode('');
    setDismissed(dismissedSuggestions.has(dismissalKey));
    // Add the V3 public key to this device without changing its trusted identity.
    void registerCurrentDevice().catch((cause: unknown) => {
      if (!alive) return;
      if (responseCode(cause) === 'STEP_UP_REQUIRED') setNeedsStepUp(true);
      else setError(errorMessage(cause, 'Could not register this device’s V3 key.'));
    }).finally(() => { if (alive) void refresh().catch(() => {}); });
    const interval = setInterval(() => { if (alive) void refresh().catch(() => {}); }, 30_000);
    const socket = getSocket(AUTH_BASE);
    const onUpgrade = (payload: {conversationId?:string}) => {
      if (alive && payload.conversationId === conversationId) void refresh().catch(() => {});
    };
    socket?.on('dm:v3-upgrade:updated', onUpgrade);
    socket?.on('dm:keys:updated', onUpgrade);
    return () => {
      alive = false;
      invalidateRefresh();
      clearInterval(interval);
      socket?.off('dm:v3-upgrade:updated', onUpgrade);
      socket?.off('dm:keys:updated', onUpgrade);
    };
  }, [refresh, dismissalKey, conversationId, invalidateRefresh]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
      onChanged();
    } catch (cause) {
      const serverError = (cause as {response?:{data?:{error?:string}}})?.response?.data?.error;
      setError(serverError || (cause instanceof Error ? cause.message : 'Could not upgrade this DM.'));
    } finally { setBusy(false); }
  };

  const registerV3Key = async (withTotp: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (withTotp) await createAuthenticatedApi().post('/api/security/step-up', { totpCode });
      await registerCurrentDevice({ force: true });
      setNeedsStepUp(false);
      setTotpCode('');
      await refresh();
      onChanged();
    } catch (cause) {
      if (responseCode(cause) === 'STEP_UP_REQUIRED') setNeedsStepUp(true);
      setError(errorMessage(cause, 'Could not register this device’s V3 key.'));
    } finally { setBusy(false); }
  };

  if (!manifest) return null;
  const canInitiateV3 = canInitiateDMV3();
  if (canInitiateV3 && manifest.activeSuite === undefined) return <View style={{ marginHorizontal: 12, marginTop: 8, padding: 10,
    borderRadius: 8, borderWidth: 1, borderColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev1 }}>
    <Text variant="caption" color={theme.colors.text2}>Central needs a V3 update before this DM can use hybrid encryption.</Text>
  </View>;
  const trusted = manifest.devices.filter((device) => device.dmTrustState === 'trusted');
  const v3Ready = trusted.filter((device) => device.dmPublicKey && device.dmPqPublicKey);
  const unreadyCount = trusted.filter((device) => !device.dmPublicKey || !device.dmPqPublicKey).length;
  const tooManyDevices = v3Ready.length > MAX_V3_TRUSTED_DEVICES;
  const participants = manifest.participantUserIds ?? [...new Set(manifest.devices.map((device) => device.userId))];
  const ready = participants.length === 2 && participants.every((id) => v3Ready.some((device) => device.userId === id));
  const local = manifest.devices.find((device) => device.id === localDeviceId && device.userId === userId);
  const needsOwnKey = !local?.dmPublicKey || !local?.dmPqPublicKey;
  const needsTrust = Boolean(local && local.dmTrustState !== 'trusted');
  const needsOwnUpdate = needsOwnKey || needsTrust;
  if (manifest.activeSuite === 'v3') {
    if (!needsOwnUpdate) return null;
    return <View style={{ marginHorizontal: 12, marginTop: 8, padding: 10, gap: 7, borderRadius: 8,
      borderWidth: 1, borderColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev1 }}>
      <Text variant="bodySmall" style={{ fontWeight: '700' }}>Set up V3 on this device</Text>
      <Text variant="caption" color={theme.colors.text2}>
        {needsTrust
          ? 'Approve this device in Account Security before it can receive the V3 DM key.'
          : 'This device needs a V3 key before it can decrypt new messages. Verify with your passkey or 2FA if asked, then receive the DM key from a trusted device.'}
      </Text>
      {needsOwnKey && needsStepUp ? <TextInput accessibilityLabel="2FA code to add V3 key"
        keyboardType={oneTimeCodeKeyboardType} textContentType="oneTimeCode" value={totpCode}
        onChangeText={setTotpCode} maxLength={6} placeholder="6-digit 2FA code"
        placeholderTextColor={theme.colors.text3} style={{ color: theme.colors.text,
          borderColor: theme.colors.lineSoft, borderWidth: 1, borderRadius: 8, padding: 8 }} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {needsOwnKey ? <Pressable accessibilityRole="button" disabled={busy || (needsStepUp && !/^\d{6}$/.test(totpCode))}
          onPress={() => void registerV3Key(needsStepUp)} style={{ paddingHorizontal: 10, paddingVertical: 6,
            borderRadius: 6, backgroundColor: theme.colors.accent }}>
          <Text variant="caption" color={theme.colors.textOnAccent}>{needsStepUp ? 'Verify and add V3 key' : 'Add V3 key'}</Text>
        </Pressable> : null}
        <Pressable accessibilityRole="button" onPress={onOpenAccountSecurity}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.bgElev3 }}>
          <Text variant="caption">Account Security</Text>
        </Pressable>
      </View>
      {error ? <Text variant="caption" color={theme.colors.danger}>{error}</Text> : null}
    </View>;
  }
  const pending = proposal?.status === 'pending';
  if (!canInitiateV3 && !needsOwnUpdate && !pending && !error) return null;
  if (canInitiateV3 && manifest.activeSuite === 'v2' && !pending && dismissed && !tooManyDevices) return null;
  if (canInitiateV3 && manifest.activeKeyVersion == null && ready && !needsOwnUpdate && !tooManyDevices) return null;
  const heading = manifest.activeKeyVersion == null
    ? canInitiateV3 ? 'Prepare V3 DM' : 'Device encryption'
    : pending ? 'V2 DM · V3 upgrade pending' : 'V2 encrypted DM';
  const text = !canInitiateV3
    ? pending
      ? proposal.proposerUserId === userId
        ? 'Your V3 request is pending. V2 messages continue until the other person accepts.'
        : 'The other person offered V3. Update CatRealm to accept; V2 messages continue.'
      : 'This device needs its encryption key registered before messaging. Verify with your authenticator if asked.'
    : tooManyDevices
    ? `V3 cannot start: this DM has ${v3Ready.length} V3-ready devices across both people, and V3 supports at most ${MAX_V3_TRUSTED_DEVICES}. Remove unused devices in Account Security, or ask the other person to manage theirs.${manifest.activeSuite === 'v2' ? ' V2 messages continue meanwhile.' : ''}`
    : manifest.activeKeyVersion == null
    ? ready
      ? 'This device needs its own V3 key before it can start this DM. Another trusted device on this account may already be ready.'
      : 'New DMs use V3 hybrid encryption. Each person needs at least one trusted, V3-ready device before messaging.'
    : pending
      ? proposal.proposerUserId === userId
        ? 'V3 upgrade requested. V2 messages continue until the other person accepts.'
        : 'The other person offered to upgrade this DM to V3. Your V2 history will stay readable.'
      : ready
        ? `Upgrade this DM to V3 hybrid encryption. V2 history stays here.${unreadyCount > 0 ? ` ${unreadyCount} other trusted ${unreadyCount === 1 ? 'device will' : 'devices will'} need a V3 key before ${unreadyCount === 1 ? 'it can' : 'they can'} decrypt new messages.` : ''}`
        : 'V3 upgrade needs at least one trusted, V3-ready device for each person. V2 messages continue.';

  return <View style={{ marginHorizontal: 12, marginTop: 8, padding: 10, gap: 7, borderRadius: 8,
    borderWidth: 1, borderColor: theme.colors.lineSoft, backgroundColor: theme.colors.bgElev1 }}>
    <Text variant="bodySmall" style={{ fontWeight: '700' }}>{heading}</Text>
    <Text variant="caption" color={theme.colors.text2}>{text}</Text>
    {needsOwnUpdate ? <Text variant="caption" color={theme.colors.text2}>
      {needsTrust
        ? 'This device needs approval in Account Security before it can receive DM keys. Keep this app’s data intact.'
        : 'Add a V3 key to this device while keeping its existing trust and V2 history. Verify with your authenticator if asked.'}
    </Text> : null}
    {needsOwnKey && needsStepUp ? <TextInput
      accessibilityLabel="2FA code to add V3 key" keyboardType={oneTimeCodeKeyboardType}
      textContentType="oneTimeCode" value={totpCode} onChangeText={setTotpCode}
      maxLength={6} placeholder="6-digit 2FA code" placeholderTextColor={theme.colors.text3}
      style={{ color: theme.colors.text, borderColor: theme.colors.lineSoft, borderWidth: 1, borderRadius: 8, padding: 8 }}
    /> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {canInitiateV3 && manifest.activeSuite === 'v2' && pending && proposal.proposerUserId !== userId ? (
        <Pressable accessibilityRole="button" disabled={busy || tooManyDevices || needsOwnUpdate} onPress={() => void run(() => acceptV3Upgrade(conversationId, proposal.proposalId))}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.accent }}>
          <Text variant="caption" color={theme.colors.textOnAccent}>Accept V3 upgrade</Text>
        </Pressable>
      ) : null}
      {manifest.activeSuite === 'v2' && pending && proposal.proposerUserId === userId ? (
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void run(() => cancelV3Upgrade(conversationId, proposal.proposalId))}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.bgElev3 }}>
          <Text variant="caption">Cancel request</Text>
        </Pressable>
      ) : null}
      {canInitiateV3 && manifest.activeSuite === 'v2' && !pending && ready ? (
        <Pressable accessibilityRole="button" disabled={busy || tooManyDevices || needsOwnUpdate} onPress={() => void run(() => proposeV3Upgrade(conversationId))}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.accent }}>
          <Text variant="caption" color={theme.colors.textOnAccent}>Upgrade to V3</Text>
        </Pressable>
      ) : null}
      {canInitiateV3 && manifest.activeSuite === 'v2' && !pending && !tooManyDevices ? (
        <Pressable accessibilityRole="button" onPress={() => { dismissedSuggestions.add(dismissalKey); setDismissed(true); }}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.bgElev3 }}>
          <Text variant="caption">Not now</Text>
        </Pressable>
      ) : null}
      {(needsOwnUpdate || (canInitiateV3 && tooManyDevices)) ? <Pressable accessibilityRole="button" onPress={onOpenAccountSecurity}
        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.bgElev3 }}>
        <Text variant="caption">{canInitiateV3 && tooManyDevices ? 'Manage devices' : 'Account Security'}</Text>
      </Pressable> : null}
      {needsOwnKey ? <Pressable accessibilityRole="button" disabled={busy || (needsStepUp && !/^\d{6}$/.test(totpCode))}
        onPress={() => void registerV3Key(needsStepUp)}
        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: theme.colors.bgElev3 }}>
        <Text variant="caption">{needsStepUp ? 'Verify and add V3 key' : 'Retry V3 key registration'}</Text>
      </Pressable> : null}
    </View>
    {error ? <Text variant="caption" color={theme.colors.danger}>{error}</Text> : null}
  </View>;
}
