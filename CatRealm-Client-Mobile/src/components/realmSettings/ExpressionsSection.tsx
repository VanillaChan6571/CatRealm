import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, TextInput, View } from 'react-native';
import { Check, Pencil, X } from 'lucide-react-native';
import { Pressable, Text } from '@/components';
import { refreshExpressions } from '@/lib/expressionCache';
import { useTheme } from '@/theme';
import { canRealm, type RealmSettingsUser } from './realmSettingsSections';
import { realmErrorMessage, useRealmApi } from './useRealmApi';

interface RealmExpression {
  id: string;
  name: string;
  type: 'emotes' | 'anim-emotes' | 'stickers' | 'anim-stickers';
  absolute_url?: string;
}

const TYPE_LABEL: Record<RealmExpression['type'], string> = {
  emotes: 'Emote',
  'anim-emotes': 'Animated emote',
  stickers: 'Sticker',
  'anim-stickers': 'Animated sticker',
};

function canRename(user: RealmSettingsUser | null, expression: RealmExpression): boolean {
  return canRealm(user, expression.type.includes('sticker') ? 'MANAGE_CUSTOM_STICKERS' : 'MANAGE_CUSTOM_EMOTES');
}

/** Mobile Realm settings: rename custom expressions while preserving old message aliases. */
export function ExpressionsSection({ serverId, realmUser }: {
  serverId: string | undefined;
  realmUser: RealmSettingsUser | null;
}) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const mountedRef = useRef(true);
  const [expressions, setExpressions] = useState<RealmExpression[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => () => { mountedRef.current = false; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const realm = await getRealmApi();
      const { data } = await realm.api.get<RealmExpression[]>('/api/expressions');
      if (!mountedRef.current || !realm.isCurrent()) return;
      setExpressions(Array.isArray(data) ? data : []);
      setLoadError(null);
    } catch (error) {
      if (mountedRef.current) setLoadError(realmErrorMessage(error, error instanceof Error ? error.message : 'Could not load expressions.'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [getRealmApi]);

  useEffect(() => { void load(); }, [load]);

  const startRename = (expression: RealmExpression) => {
    if (!canRename(realmUser, expression) || busyId) return;
    setEditingId(expression.id);
    setDraftName(expression.name);
    setSaveError(null);
  };

  const saveRename = async (expression: RealmExpression) => {
    if (!canRename(realmUser, expression) || busyId || editingId !== expression.id) return;
    const name = draftName.trim();
    if (!name) {
      setSaveError('Enter a name for this expression.');
      return;
    }
    setBusyId(expression.id);
    setSaveError(null);
    try {
      const realm = await getRealmApi();
      const { data } = await realm.api.patch<RealmExpression>(
        '/api/expressions/' + encodeURIComponent(expression.id), { name },
      );
      if (!mountedRef.current || !realm.isCurrent()) return;
      setExpressions((current) => current.map((item) =>
        item.id === expression.id ? { ...item, ...data, id: expression.id } : item));
      setEditingId(null);
      setDraftName('');
      refreshExpressions(realm.serverUrl);
    } catch (error) {
      if (mountedRef.current) setSaveError(realmErrorMessage(error, error instanceof Error ? error.message : 'Could not rename expression.'));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];
  const buttonStyle = [styles.button, { backgroundColor: theme.colors.bgElev2 }];

  if (loading && expressions.length === 0) {
    return <ActivityIndicator accessibilityLabel="Loading Realm expressions" color={theme.colors.accent} style={styles.spinner} />;
  }

  if (loadError && expressions.length === 0) {
    return (
      <View style={cardStyle}>
        <Text variant="bodySmall" color={theme.colors.danger}>{loadError}</Text>
        <Pressable haptic accessibilityRole="button" onPress={() => void load()} style={buttonStyle}>
          <Text variant="bodySmall" weight="600">Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.body}>
      <Text variant="bodySmall" color={theme.colors.text2}>
        Rename custom emotes and stickers here. Uploading and removing them is available in the desktop or web app.
      </Text>
      {loadError ? <Text variant="bodySmall" color={theme.colors.danger}>{loadError}</Text> : null}
      {expressions.length === 0 ? (
        <View style={cardStyle}>
          <Text variant="bodySmall" color={theme.colors.text2}>This Realm has no custom emotes or stickers.</Text>
        </View>
      ) : expressions.map((expression) => {
        const editing = editingId === expression.id;
        const busy = busyId === expression.id;
        const allowed = canRename(realmUser, expression);
        return (
          <View key={expression.id} style={cardStyle}>
            <View style={styles.row}>
              {expression.absolute_url ? (
                <Image source={{ uri: expression.absolute_url }} style={styles.preview} accessibilityLabel={expression.name + ' preview'} />
              ) : null}
              <View style={styles.details}>
                <Text variant="bodySmall" weight="600" numberOfLines={1}>:{expression.name}:</Text>
                <Text variant="caption" color={theme.colors.text3}>{TYPE_LABEL[expression.type]}</Text>
              </View>
              {allowed && !editing ? (
                <Pressable haptic accessibilityRole="button" accessibilityLabel={'Rename ' + expression.name}
                  onPress={() => startRename(expression)} style={buttonStyle}>
                  <Pencil size={16} color={theme.colors.text} />
                  <Text variant="bodySmall">Rename</Text>
                </Pressable>
              ) : null}
            </View>
            {editing ? (
              <>
                <TextInput value={draftName} onChangeText={(value) => { setDraftName(value); setSaveError(null); }}
                  accessibilityLabel={'New name for ' + expression.name} autoCapitalize="none" autoCorrect={false}
                  maxLength={64} placeholder="Expression name" placeholderTextColor={theme.colors.text3}
                  style={[styles.input, { backgroundColor: theme.colors.bgElev2, borderColor: theme.colors.lineSoft, color: theme.colors.text }]} />
                <Text variant="caption" color={theme.colors.text3}>Letters, numbers, hyphens and underscores. Spaces become hyphens.</Text>
                {saveError ? <Text variant="bodySmall" color={theme.colors.danger}>{saveError}</Text> : null}
                <View style={styles.actions}>
                  <Pressable haptic accessibilityRole="button" accessibilityLabel={'Cancel rename ' + expression.name}
                    disabled={busy} onPress={() => { setEditingId(null); setSaveError(null); }} style={[buttonStyle, styles.action]}>
                    <X size={16} color={theme.colors.text} />
                    <Text variant="bodySmall">Cancel</Text>
                  </Pressable>
                  <Pressable haptic accessibilityRole="button" accessibilityLabel={'Save rename ' + expression.name}
                    disabled={busy || !draftName.trim()} onPress={() => void saveRename(expression)}
                    style={[styles.button, styles.action, { backgroundColor: theme.colors.accent, opacity: busy || !draftName.trim() ? 0.55 : 1 }]}>
                    {busy ? <ActivityIndicator color={theme.colors.textOnAccent} /> : <Check size={16} color={theme.colors.textOnAccent} />}
                    <Text variant="bodySmall" weight="600" color={theme.colors.textOnAccent}>Save</Text>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginTop: 24 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  preview: { width: 40, height: 40, resizeMode: 'contain' },
  details: { flex: 1 },
  button: { minHeight: 44, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1 },
});
