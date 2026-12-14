import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TextInput, View } from 'react-native';
import { Ban, ChevronDown, ChevronUp, Search, UserX } from 'lucide-react-native';
import { Avatar, Pressable, Text } from '@/components';
import { useTheme } from '@/theme';
import type { AccountType } from '@/types';
import { canRealm, type RealmSettingsUser } from './realmSettingsSections';
import { realmErrorMessage, useRealmApi } from './useRealmApi';

interface RealmMember {
  id: string;
  username: string;
  avatar: string | null;
  role: string;
  roleIds: string[];
  isOwner: boolean;
  accountType?: AccountType;
}

interface RealmRole {
  id: string;
  name: string;
  color: string | null;
  is_default?: boolean | number;
}

/** Desktop's Members tab: assign roles, kick and ban. */
export function MembersSection({ serverId, realmUser }: { serverId: string | undefined; realmUser: RealmSettingsUser | null }) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const mountedRef = useRef(true);
  const [members, setMembers] = useState<RealmMember[]>([]);
  const [roles, setRoles] = useState<RealmRole[]>([]);
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const canKick = canRealm(realmUser, 'KICK_MEMBER');
  const canBan = canRealm(realmUser, 'BAN_MEMBER');
  // The Realm refuses role changes on the owner from anyone but the owner.
  const viewerIsOwner = !!realmUser?.isOwner || realmUser?.role === 'owner';

  useEffect(() => () => { mountedRef.current = false; }, []);

  const load = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    try {
      const realm = await getRealmApi();
      const [usersResponse, rolesResponse] = await Promise.all([
        realm.api.get<RealmMember[]>('/api/admin/users'),
        realm.api.get<RealmRole[]>('/api/admin/roles'),
      ]);
      if (!mountedRef.current || !realm.isCurrent()) return;
      setMembers(Array.isArray(usersResponse.data) ? usersResponse.data : []);
      setRoles(Array.isArray(rolesResponse.data) ? rolesResponse.data : []);
      setServerUrl(realm.serverUrl);
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not load members.'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [getRealmApi]);

  useEffect(() => { void load(true); }, [load]);

  const runForMember = async (memberId: string, action: (realm: Awaited<ReturnType<typeof getRealmApi>>) => Promise<void>, failure: string) => {
    if (busyId) return;
    setBusyId(memberId);
    try {
      const realm = await getRealmApi();
      await action(realm);
      if (!mountedRef.current || !realm.isCurrent()) return;
      await load(false);
    } catch (err) {
      if (mountedRef.current) Alert.alert(failure, realmErrorMessage(err, err instanceof Error ? err.message : failure));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const toggleRole = (member: RealmMember, role: RealmRole) => {
    const roleIds = member.roleIds.includes(role.id)
      ? member.roleIds.filter((id) => id !== role.id)
      : [...member.roleIds, role.id];
    void runForMember(member.id, async ({ api }) => {
      await api.put(`/api/admin/users/${encodeURIComponent(member.id)}/roles`, { roleIds });
    }, 'Could not update roles');
  };

  const confirmRemoval = (member: RealmMember, kind: 'kick' | 'ban') => {
    const verb = kind === 'kick' ? 'Kick' : 'Ban';
    const message = kind === 'kick'
      ? `${member.username} will be removed from this Realm. They can rejoin with an invite.`
      : `${member.username} will be removed from this Realm and cannot rejoin until unbanned.`;
    Alert.alert(`${verb} ${member.username}?`, message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: verb,
        style: 'destructive',
        onPress: () => {
          void runForMember(member.id, async ({ api }) => {
            await api.post(`/api/admin/users/${encodeURIComponent(member.id)}/${kind}`, { reason: '' });
          }, `Could not ${kind} ${member.username}`);
        },
      },
    ]);
  };

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? members.filter((member) => member.username.toLowerCase().includes(needle)) : members;
  }, [members, query]);

  if (loading) {
    return <ActivityIndicator accessibilityLabel="Loading members" color={theme.colors.accent} style={styles.spinner} />;
  }

  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];

  if (error) {
    return (
      <View style={cardStyle}>
        <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text>
        <Pressable haptic accessibilityRole="button" onPress={() => void load(true)}
          style={[styles.button, { backgroundColor: theme.colors.bgElev2 }]}>
          <Text variant="bodySmall" weight="600">Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.body}>
      <Text variant="caption" color={theme.colors.text3}>
        {members.length === 1 ? '1 member' : `${members.length} members`}
      </Text>
      <View style={[styles.search, { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft }]}>
        <Search size={18} color={theme.colors.text3} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search members" placeholderTextColor={theme.colors.text3}
          accessibilityLabel="Search members" autoCapitalize="none" autoCorrect={false}
          style={[styles.searchInput, { color: theme.colors.text }]} />
      </View>
      {filtered.length === 0 ? (
        <Text variant="bodySmall" color={theme.colors.text2} style={styles.empty}>
          {query.trim() ? `No members match "${query.trim()}".` : 'This Realm has no members yet.'}
        </Text>
      ) : null}
      {filtered.map((member) => {
        const expanded = expandedId === member.id;
        const busy = busyId === member.id;
        const rolesLocked = member.isOwner && !viewerIsOwner;
        const heldRoles = roles.filter((role) => member.roleIds.includes(role.id));
        return (
          <View key={member.id} style={cardStyle}>
            <Pressable haptic accessibilityRole="button" accessibilityState={{ expanded }}
              accessibilityLabel={`${member.username}, ${expanded ? 'hide' : 'show'} actions`}
              onPress={() => setExpandedId(expanded ? null : member.id)} style={styles.memberRow}>
              <Avatar username={member.username} uri={member.avatar} baseUrl={serverUrl}
                accountType={member.accountType ?? null} size={44} showStatus={false} />
              <View style={styles.memberInfo}>
                <View style={styles.nameRow}>
                  <Text variant="body" weight="600" numberOfLines={1} style={styles.shrink}>{member.username}</Text>
                  {member.isOwner ? <Badge label="Owner" color={theme.colors.accent} /> : null}
                  {member.role === 'admin' && !member.isOwner ? <Badge label="Admin (legacy)" color={theme.colors.danger} /> : null}
                </View>
                {heldRoles.length ? (
                  <View style={styles.chips}>
                    {heldRoles.map((role) => (
                      <View key={role.id} style={[styles.tag, { borderColor: role.color || theme.colors.lineSoft }]}>
                        <Text variant="caption" color={role.color || theme.colors.text2}>{role.name}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
              {busy ? <ActivityIndicator accessibilityLabel={`Saving ${member.username}`} color={theme.colors.accent} />
                : expanded ? <ChevronUp size={18} color={theme.colors.text3} /> : <ChevronDown size={18} color={theme.colors.text3} />}
            </Pressable>
            {expanded ? (
              <View style={[styles.actions, { borderTopColor: theme.colors.lineSoft }]}>
                <Text variant="caption" color={theme.colors.text3}>
                  {rolesLocked ? 'Roles (only the owner can change the owner\'s roles)'
                    : member.isOwner ? 'Roles (the owner keeps every permission)' : 'Roles'}
                </Text>
                <View style={styles.chips}>
                  {roles.map((role) => {
                    const held = member.roleIds.includes(role.id);
                    const isDefault = !!role.is_default;
                    const locked = isDefault || rolesLocked;
                    return (
                      <Pressable key={role.id} haptic accessibilityRole="switch"
                        accessibilityState={{ checked: held, disabled: locked || busy }}
                        accessibilityLabel={isDefault ? `${role.name}, everyone has this role` : `${role.name} role`}
                        disabled={locked || busy} onPress={() => toggleRole(member, role)}
                        style={[styles.roleToggle, {
                          backgroundColor: held ? theme.colors.accent : theme.colors.bgElev2,
                          opacity: locked ? 0.5 : 1,
                        }]}>
                        <Text variant="bodySmall" weight="600" color={held ? theme.colors.textOnAccent : theme.colors.text2}>{role.name}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {!member.isOwner && (canKick || canBan) ? (
                  <View style={styles.buttonRow}>
                    {canKick ? (
                      <Pressable haptic accessibilityRole="button" accessibilityLabel={`Kick ${member.username}`} disabled={busy}
                        onPress={() => confirmRemoval(member, 'kick')} style={[styles.button, styles.flex, { backgroundColor: theme.colors.bgElev2 }]}>
                        <UserX size={16} color={theme.colors.text} />
                        <Text variant="bodySmall" weight="600">Kick</Text>
                      </Pressable>
                    ) : null}
                    {canBan ? (
                      <Pressable haptic accessibilityRole="button" accessibilityLabel={`Ban ${member.username}`} disabled={busy}
                        onPress={() => confirmRemoval(member, 'ban')} style={[styles.button, styles.flex, { backgroundColor: theme.colors.danger }]}>
                        <Ban size={16} color={theme.colors.textOnAccent} />
                        <Text variant="bodySmall" weight="600" color={theme.colors.textOnAccent}>Ban</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.badge, { backgroundColor: color + '26' }]}>
      <Text variant="caption" weight="600" color={color}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginTop: 24 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 10 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12 },
  searchInput: { flex: 1, paddingVertical: 11, fontSize: 16 },
  empty: { textAlign: 'center', paddingVertical: 24 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  memberInfo: { flex: 1, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shrink: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  actions: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 10 },
  roleToggle: { minHeight: 36, borderRadius: 999, paddingHorizontal: 14, justifyContent: 'center' },
  buttonRow: { flexDirection: 'row', gap: 8 },
  button: { minHeight: 44, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12 },
  flex: { flex: 1 },
});
