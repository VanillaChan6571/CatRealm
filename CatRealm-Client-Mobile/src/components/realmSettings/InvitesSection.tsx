import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Share, StyleSheet, View } from 'react-native';
import { Link as LinkIcon, Plus, Share2, Trash2 } from 'lucide-react-native';
import { CreateInviteModal, Pressable, Text } from '@/components';
import { useTheme } from '@/theme';
import { canRealm, type RealmSettingsUser } from './realmSettingsSections';
import { realmErrorMessage, useRealmApi, type RealmApiHandle } from './useRealmApi';

interface RealmInvite {
  code: string;
  channel_id: string | null;
  channel_name: string | null;
  creator_username: string | null;
  max_uses: number;
  current_uses: number;
  expires_at: number | null;
  created_at: number;
}

/** The public link desktop copies for an invite. */
export const INVITE_LINK_BASE = 'https://catrealm.app/invite/';

export function inviteExpiryLabel(expiresAt: number | null, nowSeconds = Math.floor(Date.now() / 1000)): string {
  if (!expiresAt) return 'Never expires';
  if (expiresAt < nowSeconds) return 'Expired';
  const hours = Math.floor((expiresAt - nowSeconds) / 3600);
  const days = Math.floor(hours / 24);
  if (days > 0) return `Expires in ${days}d`;
  if (hours > 0) return `Expires in ${hours}h`;
  return 'Expires in under 1h';
}

/** Desktop's Invites tab: create, share and revoke invite links. */
export function InvitesSection({ serverId, realmUser }: { serverId: string | undefined; realmUser: RealmSettingsUser | null }) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const mountedRef = useRef(true);
  const [invites, setInvites] = useState<RealmInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [creator, setCreator] = useState<RealmApiHandle | null>(null);
  const canCreate = canRealm(realmUser, 'CREATE_INVITE');

  useEffect(() => () => { mountedRef.current = false; }, []);

  const load = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    try {
      const realm = await getRealmApi();
      const { data } = await realm.api.get<RealmInvite[]>('/api/invites');
      if (!mountedRef.current || !realm.isCurrent()) return;
      setInvites(Array.isArray(data) ? data : []);
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not load invites.'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [getRealmApi]);

  useEffect(() => { void load(true); }, [load]);

  const openCreate = async () => {
    try {
      const realm = await getRealmApi();
      if (mountedRef.current) setCreator(realm);
    } catch (err) {
      Alert.alert('Could not create an invite', realmErrorMessage(err, err instanceof Error ? err.message : 'Please try again.'));
    }
  };

  const confirmRevoke = (invite: RealmInvite) => {
    Alert.alert('Revoke this invite?', `The link for ${invite.code} will stop working. People who already joined stay in the Realm.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (busyCode) return;
            setBusyCode(invite.code);
            try {
              const realm = await getRealmApi();
              await realm.api.delete(`/api/invites/${encodeURIComponent(invite.code)}`);
              if (mountedRef.current && realm.isCurrent()) {
                setInvites((current) => current.filter((entry) => entry.code !== invite.code));
              }
            } catch (err) {
              if (mountedRef.current) Alert.alert('Could not revoke the invite', realmErrorMessage(err, 'Please try again.'));
            } finally {
              if (mountedRef.current) setBusyCode(null);
            }
          })();
        },
      },
    ]);
  };

  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];

  const createButton = canCreate ? (
    <Pressable haptic accessibilityRole="button" accessibilityLabel="Create invite" onPress={() => void openCreate()}
      style={[styles.button, { backgroundColor: theme.colors.accent }]}>
      <Plus size={16} color={theme.colors.textOnAccent} />
      <Text variant="bodySmall" weight="600" color={theme.colors.textOnAccent}>Create invite</Text>
    </Pressable>
  ) : null;

  return (
    <View style={styles.body}>
      {loading ? (
        <ActivityIndicator accessibilityLabel="Loading invites" color={theme.colors.accent} style={styles.spinner} />
      ) : error ? (
        <View style={cardStyle}>
          <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text>
          <Pressable haptic accessibilityRole="button" onPress={() => void load(true)}
            style={[styles.button, { backgroundColor: theme.colors.bgElev2 }]}>
            <Text variant="bodySmall" weight="600">Try again</Text>
          </Pressable>
        </View>
      ) : invites.length === 0 ? (
        <View style={[cardStyle, styles.emptyCard]}>
          <LinkIcon size={28} color={theme.colors.text3} />
          <Text variant="bodySmall" color={theme.colors.text2}>This Realm has no active invites.</Text>
          {createButton}
        </View>
      ) : (
        <>
          {createButton}
          {invites.map((invite) => {
            const busy = busyCode === invite.code;
            const uses = invite.max_uses > 0 ? `${invite.current_uses} / ${invite.max_uses} uses` : `${invite.current_uses} uses, no limit`;
            return (
              <View key={invite.code} style={cardStyle} accessibilityLabel={`Invite ${invite.code}`}>
                <Text variant="mono" color={theme.colors.accent} selectable>{invite.code}</Text>
                <Text variant="caption" color={theme.colors.text2}>
                  {invite.channel_name ? `# ${invite.channel_name}` : 'Any channel'}
                  {invite.creator_username ? ` · by ${invite.creator_username}` : ''}
                </Text>
                <Text variant="caption" color={theme.colors.text3}>{uses} · {inviteExpiryLabel(invite.expires_at)}</Text>
                <View style={styles.buttonRow}>
                  <Pressable haptic accessibilityRole="button" accessibilityLabel={`Share invite ${invite.code}`}
                    onPress={() => void Share.share({ message: `${INVITE_LINK_BASE}${invite.code}` })}
                    style={[styles.button, styles.flex, { backgroundColor: theme.colors.bgElev2 }]}>
                    <Share2 size={16} color={theme.colors.text} />
                    <Text variant="bodySmall" weight="600">Share</Text>
                  </Pressable>
                  <Pressable haptic accessibilityRole="button" accessibilityLabel={`Revoke invite ${invite.code}`} disabled={busy}
                    onPress={() => confirmRevoke(invite)}
                    style={[styles.button, styles.flex, { backgroundColor: theme.colors.bgElev2, opacity: busy ? 0.55 : 1 }]}>
                    {busy ? <ActivityIndicator color={theme.colors.danger} /> : <Trash2 size={16} color={theme.colors.danger} />}
                    <Text variant="bodySmall" weight="600" color={theme.colors.danger}>Revoke</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </>
      )}
      <CreateInviteModal
        visible={creator !== null}
        serverUrl={creator?.serverUrl}
        token={creator?.token}
        onCreated={() => { if (creator?.isCurrent()) void load(false); }}
        onClose={() => setCreator(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginTop: 24 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 6 },
  emptyCard: { alignItems: 'center', gap: 10, padding: 24 },
  buttonRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
  button: { minHeight: 44, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 14 },
  flex: { flex: 1 },
});
