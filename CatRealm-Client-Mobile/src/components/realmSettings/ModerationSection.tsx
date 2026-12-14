import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';
import { Pressable, Text } from '@/components';
import { useTheme } from '@/theme';
import { realmErrorMessage, useRealmApi } from './useRealmApi';

interface ModerationSettings {
  banned_words: string[];
  default_slowmode: number;
  timeout_defaults: Record<string, unknown>;
}

export const MAX_SLOWMODE_SECONDS = 3600;

/** Splits the comma-separated banned words field the way desktop does. */
export function parseBannedWords(input: string): string[] {
  return input.split(',').map((word) => word.trim()).filter((word) => word.length > 0);
}

/** Desktop's Moderation tab: the banned words filter and the default slowmode. */
export function ModerationSection({ serverId }: { serverId: string | undefined }) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const mountedRef = useRef(true);
  const [settings, setSettings] = useState<ModerationSettings | null>(null);
  const [bannedWords, setBannedWords] = useState('');
  const [slowmode, setSlowmode] = useState('0');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => () => { mountedRef.current = false; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const realm = await getRealmApi();
      const { data } = await realm.api.get<ModerationSettings>('/api/moderation/settings');
      if (!mountedRef.current || !realm.isCurrent()) return;
      const next: ModerationSettings = {
        banned_words: Array.isArray(data?.banned_words) ? data.banned_words : [],
        default_slowmode: Number(data?.default_slowmode) || 0,
        timeout_defaults: data?.timeout_defaults && typeof data.timeout_defaults === 'object' ? data.timeout_defaults : {},
      };
      setSettings(next);
      setBannedWords(next.banned_words.join(', '));
      setSlowmode(String(next.default_slowmode));
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not load moderation settings.'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [getRealmApi]);

  useEffect(() => { void load(); }, [load]);

  const slowmodeSeconds = Number(slowmode);
  const slowmodeValid = /^\d+$/.test(slowmode) && slowmodeSeconds <= MAX_SLOWMODE_SECONDS;

  const save = async () => {
    if (!settings || saving || !slowmodeValid) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const realm = await getRealmApi();
      await realm.api.put('/api/moderation/settings', {
        ...settings,
        banned_words: parseBannedWords(bannedWords),
        default_slowmode: slowmodeSeconds,
      });
      if (!mountedRef.current || !realm.isCurrent()) return;
      await load();
      if (mountedRef.current) setSaved(true);
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not save moderation settings.'));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  if (loading && !settings) {
    return <ActivityIndicator accessibilityLabel="Loading moderation settings" color={theme.colors.accent} style={styles.spinner} />;
  }

  const cardStyle = [styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }];
  const fieldStyle = [styles.input, { backgroundColor: theme.colors.bgElev2, color: theme.colors.text, borderColor: theme.colors.lineSoft }];

  if (!settings) {
    return (
      <View style={cardStyle}>
        <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text>
        <Pressable haptic accessibilityRole="button" onPress={() => void load()} style={[styles.button, { backgroundColor: theme.colors.bgElev2 }]}>
          <Text variant="bodySmall" weight="600">Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.body}>
      <View style={cardStyle}>
        <Text variant="subtitle">Banned words filter</Text>
        <Text variant="bodySmall" color={theme.colors.text2}>Messages containing these words are blocked. Separate words with commas.</Text>
        <TextInput value={bannedWords} onChangeText={(value) => { setBannedWords(value); setSaved(false); }}
          placeholder="word1, word2, word3" placeholderTextColor={theme.colors.text3} accessibilityLabel="Banned words"
          autoCapitalize="none" autoCorrect={false} multiline style={[fieldStyle, styles.multiline]} />
      </View>
      <View style={cardStyle}>
        <Text variant="subtitle">Default slowmode</Text>
        <Text variant="bodySmall" color={theme.colors.text2}>Seconds members wait between messages in new channels. 0 turns it off.</Text>
        <TextInput value={slowmode} onChangeText={(value) => { setSlowmode(value.replace(/\D/g, '').slice(0, 4)); setSaved(false); }}
          accessibilityLabel="Default slowmode in seconds" keyboardType="number-pad" maxLength={4} style={fieldStyle} />
        {!slowmodeValid ? (
          <Text variant="caption" color={theme.colors.danger}>Use a whole number from 0 to {MAX_SLOWMODE_SECONDS}.</Text>
        ) : null}
      </View>
      <View style={[cardStyle, styles.noteCard]}>
        <Text variant="bodySmall" color={theme.colors.text2}>The child-safety report queue is reviewed in the CatRealm desktop or web app.</Text>
      </View>
      {error ? <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text> : null}
      {saved ? <Text variant="bodySmall" color={theme.colors.online}>Moderation settings saved.</Text> : null}
      <Pressable haptic accessibilityRole="button" accessibilityLabel="Save moderation settings" disabled={saving || !slowmodeValid}
        onPress={() => void save()}
        style={[styles.button, { backgroundColor: theme.colors.accent, opacity: saving || !slowmodeValid ? 0.55 : 1 }]}>
        {saving ? <ActivityIndicator color={theme.colors.textOnAccent} />
          : <Text variant="bodySmall" weight="600" color={theme.colors.textOnAccent}>Save changes</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginTop: 24 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 8 },
  noteCard: { paddingVertical: 10 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  multiline: { minHeight: 88, textAlignVertical: 'top' },
  button: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
});
