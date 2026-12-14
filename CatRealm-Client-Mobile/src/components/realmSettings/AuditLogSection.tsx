import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, View } from 'react-native';
import {
  Bot,
  Hash,
  Link as LinkIcon,
  MessageSquare,
  RefreshCw,
  Settings,
  Shield,
  SmilePlus,
  UserRound,
  Webhook,
} from 'lucide-react-native';
import { Pressable, Text } from '@/components';
import { useTheme } from '@/theme';
import { formatMessageTimestamp } from '@/utils/formatTime';
import type { RealmSettingsUser } from './realmSettingsSections';
import { realmErrorMessage, useRealmApi } from './useRealmApi';

interface AuditLogEntry {
  id: string;
  action_type: string;
  moderator_id: string | null;
  target_id: string | null;
  target_type: string | null;
  channel_id: string | null;
  details: unknown;
  created_at: number;
}

interface AuditUserInfo {
  username: string;
  display_name: string | null;
  avatar: string | null;
}

interface AuditLogPage {
  logs?: AuditLogEntry[];
  users?: Record<string, AuditUserInfo>;
  total?: number;
  cursor?: string | null;
}

/** Mirrors desktop's groups, which follow the server's AUDIT_ACTIONS. */
export const AUDIT_ACTION_GROUPS: { key: string; label: string; Icon: typeof UserRound; actions: string[] }[] = [
  { key: 'member', label: 'Members', Icon: UserRound, actions: [
    'MEMBER_KICK', 'MEMBER_BAN', 'MEMBER_UNBAN', 'MEMBER_TIMEOUT', 'MEMBER_TIMEOUT_REMOVE', 'MEMBER_JOIN',
    'MEMBER_LEAVE', 'MEMBER_NICKNAME_UPDATE', 'MEMBER_ROLES_UPDATE', 'MEMBER_BASE_ROLE_UPDATE',
    'MEMBER_VOICE_MUTE', 'MEMBER_VOICE_DISCONNECT', 'MEMBER_VOICE_MOVE',
  ] },
  { key: 'message', label: 'Messages', Icon: MessageSquare, actions: ['MESSAGE_DELETE'] },
  { key: 'channel', label: 'Channels', Icon: Hash, actions: [
    'CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE', 'CHANNEL_OVERWRITE_CREATE', 'CHANNEL_OVERWRITE_UPDATE',
    'CHANNEL_OVERWRITE_DELETE', 'CATEGORY_CREATE', 'CATEGORY_UPDATE', 'CATEGORY_DELETE',
    'CATEGORY_OVERWRITE_CREATE', 'CATEGORY_OVERWRITE_UPDATE', 'CATEGORY_OVERWRITE_DELETE',
  ] },
  { key: 'role', label: 'Roles', Icon: Shield, actions: ['ROLE_CREATE', 'ROLE_UPDATE', 'ROLE_DELETE'] },
  { key: 'server', label: 'Realm', Icon: Settings, actions: [
    'SERVER_UPDATE', 'SERVER_ICON_UPDATE', 'SERVER_BANNER_UPDATE', 'MODERATION_SETTINGS_UPDATE', 'TEMPLATE_IMPORT',
    'AUDIT_RETENTION_UPDATE', 'theater_youtube_cookies_updated', 'theater_youtube_cookies_cleared',
  ] },
  { key: 'invite', label: 'Invites', Icon: LinkIcon, actions: ['INVITE_CREATE', 'INVITE_DELETE'] },
  { key: 'webhook', label: 'Webhooks', Icon: Webhook, actions: ['WEBHOOK_CREATE', 'WEBHOOK_UPDATE', 'WEBHOOK_DELETE'] },
  { key: 'bot', label: 'Bots', Icon: Bot, actions: [
    'BOT_CREATE', 'BOT_UPDATE', 'BOT_DELETE', 'BOT_TOKEN_REGENERATE', 'BOT_ENABLE', 'BOT_DISABLE',
  ] },
  { key: 'expression', label: 'Expressions', Icon: SmilePlus, actions: ['EXPRESSION_CREATE', 'EXPRESSION_UPDATE', 'EXPRESSION_DELETE'] },
];

const ICON_BY_ACTION = new Map(AUDIT_ACTION_GROUPS.flatMap((group) => group.actions.map((action) => [action, group.Icon] as const)));
const RETENTION_OPTIONS: (number | null)[] = [30, 90, 365, null];

/** "MEMBER_KICK" → "Member Kick"; legacy lowercase values too. */
export function formatAuditAction(actionType: string): string {
  return actionType.split('_').map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word)).join(' ');
}

function formatDetailValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** The same rows desktop shows under an entry. */
export function auditDetailRows(details: unknown): { label: string; value: string }[] {
  if (!details || typeof details !== 'object') return [];
  const { changes, before, after, ...rest } = details as Record<string, unknown>;
  const rows = Object.entries(rest).map(([key, value]) => ({ label: formatAuditAction(key), value: formatDetailValue(value) }));
  if (before !== undefined || after !== undefined) {
    rows.push({ label: 'Change', value: `${formatDetailValue(before)} → ${formatDetailValue(after)}` });
  }
  if (changes && typeof changes === 'object') {
    for (const [field, raw] of Object.entries(changes)) {
      const change = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      rows.push({ label: formatAuditAction(field), value: `${formatDetailValue(change.before)} → ${formatDetailValue(change.after)}` });
    }
  }
  return rows;
}

function retentionLabel(days: number | null): string {
  return days === null ? 'Forever' : `${days} days`;
}

/** Desktop's Audit Log tab: who changed what, filtered by kind, with the owner's retention choice. */
export function AuditLogSection({ serverId, realmUser }: { serverId: string | undefined; realmUser: RealmSettingsUser | null }) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [users, setUsers] = useState<Record<string, AuditUserInfo>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retentionDays, setRetentionDays] = useState<number | null | undefined>(undefined);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const isOwner = !!realmUser && !realmUser.viewAsRole && (!!realmUser.isOwner || realmUser.role === 'owner');

  useEffect(() => () => { mountedRef.current = false; }, []);

  const load = useCallback(async (append: boolean, fromCursor: string | null) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const realm = await getRealmApi();
      const params = new URLSearchParams({ limit: '50' });
      const group = AUDIT_ACTION_GROUPS.find((entry) => entry.key === groupKey);
      if (group) params.set('action_types', group.actions.join(','));
      if (append && fromCursor) params.set('cursor', fromCursor);
      const { data } = await realm.api.get<AuditLogPage>(`/api/moderation/audit-log?${params.toString()}`);
      if (!mountedRef.current || !realm.isCurrent() || request !== requestRef.current) return;
      const logs = Array.isArray(data?.logs) ? data.logs : [];
      setEntries((current) => (append ? [...current, ...logs] : logs));
      setUsers((current) => ({ ...current, ...(data?.users ?? {}) }));
      setCursor(data?.cursor ?? null);
      setTotal(data?.total ?? 0);
    } catch (err) {
      if (mountedRef.current && request === requestRef.current) {
        setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not load the audit log.'));
      }
    } finally {
      if (mountedRef.current && request === requestRef.current) setLoading(false);
    }
  }, [getRealmApi, groupKey]);

  useEffect(() => { void load(false, null); }, [load]);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    void (async () => {
      try {
        const realm = await getRealmApi();
        const { data } = await realm.api.get<{ retention_days?: number | null }>('/api/moderation/audit-log/retention');
        if (!cancelled && mountedRef.current && realm.isCurrent()) setRetentionDays(data?.retention_days ?? null);
      } catch {
        // Retention stays hidden if the Realm doesn't offer it.
      }
    })();
    return () => { cancelled = true; };
  }, [getRealmApi, isOwner]);

  const saveRetention = async (days: number | null) => {
    if (retentionSaving || days === retentionDays) return;
    setRetentionSaving(true);
    try {
      const realm = await getRealmApi();
      await realm.api.put('/api/moderation/audit-log/retention', { retention_days: days });
      if (mountedRef.current && realm.isCurrent()) setRetentionDays(days);
    } catch (err) {
      if (mountedRef.current) Alert.alert('Could not change how long the log is kept', realmErrorMessage(err, 'Please try again.'));
    } finally {
      if (mountedRef.current) setRetentionSaving(false);
    }
  };

  const actorName = (id: string | null) => {
    if (!id) return 'System';
    const info = users[id];
    return info ? info.display_name || info.username : id;
  };

  const targetName = (entry: AuditLogEntry) => {
    if (!entry.target_id) return null;
    if (entry.target_type === 'user') return actorName(entry.target_id);
    return entry.target_type ? `${entry.target_type} ${entry.target_id}` : entry.target_id;
  };

  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];
  const chip = (key: string | null, label: string) => {
    const active = groupKey === key;
    return (
      <Pressable key={key ?? 'all'} haptic accessibilityRole="button" accessibilityState={{ selected: active }}
        accessibilityLabel={`Show ${label.toLowerCase()} entries`} onPress={() => setGroupKey(key)}
        style={[styles.chip, { backgroundColor: active ? theme.colors.accent : theme.colors.bgElev2 }]}>
        <Text variant="bodySmall" weight="600" color={active ? theme.colors.textOnAccent : theme.colors.text2}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.body}>
      {isOwner && retentionDays !== undefined ? (
        <View style={cardStyle}>
          <Text variant="subtitle">Keep entries for</Text>
          <View style={styles.chipRow}>
            {RETENTION_OPTIONS.map((days) => {
              const active = retentionDays === days;
              return (
                <Pressable key={String(days)} haptic accessibilityRole="radio" accessibilityState={{ checked: active, disabled: retentionSaving }}
                  accessibilityLabel={`Keep audit log entries for ${retentionLabel(days).toLowerCase()}`}
                  disabled={retentionSaving} onPress={() => void saveRetention(days)}
                  style={[styles.chip, { backgroundColor: active ? theme.colors.accent : theme.colors.bgElev2 }]}>
                  <Text variant="bodySmall" weight="600" color={active ? theme.colors.textOnAccent : theme.colors.text2}>{retentionLabel(days)}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll} keyboardShouldPersistTaps="handled">
        {chip(null, 'All')}
        {AUDIT_ACTION_GROUPS.map((group) => chip(group.key, group.label))}
      </ScrollView>
      <View style={styles.summaryRow}>
        <Text variant="caption" color={theme.colors.text3} style={styles.flex}>
          {total === 1 ? '1 entry' : `${total} entries`}
        </Text>
        <Pressable haptic accessibilityRole="button" accessibilityLabel="Refresh audit log" disabled={loading}
          onPress={() => void load(false, null)} style={styles.iconButton}>
          <RefreshCw size={18} color={theme.colors.text2} />
        </Pressable>
      </View>
      {error ? (
        <View style={cardStyle}>
          <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text>
        </View>
      ) : null}
      {!loading && !error && entries.length === 0 ? (
        <Text variant="bodySmall" color={theme.colors.text2} style={styles.empty}>No audit log entries match.</Text>
      ) : null}
      {entries.map((entry) => {
        const Icon = ICON_BY_ACTION.get(entry.action_type) ?? Settings;
        const target = targetName(entry);
        const rows = auditDetailRows(entry.details);
        return (
          <View key={entry.id} style={cardStyle}>
            <View style={styles.entryHeader}>
              <Icon size={18} color={theme.colors.accent} />
              <Text variant="body" weight="600" style={styles.flex}>{formatAuditAction(entry.action_type)}</Text>
            </View>
            <Text variant="bodySmall" color={theme.colors.text2}>
              {actorName(entry.moderator_id)}{target ? ` → ${target}` : ''}
            </Text>
            <Text variant="caption" color={theme.colors.text3}>{formatMessageTimestamp(entry.created_at * 1000)}</Text>
            {rows.map((row, index) => (
              <Text key={index} variant="caption" color={theme.colors.text2}>
                <Text variant="caption" color={theme.colors.text3}>{row.label}: </Text>{row.value}
              </Text>
            ))}
          </View>
        );
      })}
      {loading ? <ActivityIndicator accessibilityLabel="Loading audit log" color={theme.colors.accent} style={styles.spinner} /> : null}
      {!loading && cursor ? (
        <Pressable haptic accessibilityRole="button" accessibilityLabel="Load more entries" onPress={() => void load(true, cursor)}
          style={[styles.button, { backgroundColor: theme.colors.bgElev2 }]}>
          <Text variant="bodySmall" weight="600">Load more</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginVertical: 16 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chipScroll: { flexDirection: 'row', gap: 6 },
  chip: { minHeight: 36, borderRadius: 999, paddingHorizontal: 14, justifyContent: 'center' },
  summaryRow: { flexDirection: 'row', alignItems: 'center' },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  empty: { textAlign: 'center', paddingVertical: 24 },
  entryHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  button: { minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  flex: { flex: 1 },
});
