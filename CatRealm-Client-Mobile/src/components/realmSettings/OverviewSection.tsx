import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, StyleSheet, Switch, TextInput, View } from 'react-native';
import { Info } from 'lucide-react-native';
import { Pressable, Text } from '@/components';
import { appendFormDataFile } from '@/lib/formData';
import { pickImage } from '@/lib/pickImage';
import { useServerStore } from '@/stores/serverStore';
import { useTheme } from '@/theme';
import { resolveMediaUrl } from '@/utils/mediaUrl';
import type { RealmSettingsUser } from './realmSettingsSections';
import { realmErrorMessage, useRealmApi } from './useRealmApi';

export interface RealmOverviewSettings {
  name: string;
  description: string;
  registrationOpen: boolean;
  mentionAlias: string;
  serverIcon: string | null;
  serverBanner: string | null;
  mediaMaxMb: number;
  mediaRemoveLimits: boolean;
  theaterUploadMaxMb: number;
  theaterUploadHardMaxMb: number;
  maxPins: number;
  avatarMaxMb: number;
  maxEmotes: number;
  maxAnimatedEmotes: number;
  maxStickers: number;
  maxAnimatedStickers: number;
}

type LimitKey = 'mediaMaxMb' | 'theaterUploadMaxMb' | 'maxPins' | 'avatarMaxMb'
  | 'maxEmotes' | 'maxAnimatedEmotes' | 'maxStickers' | 'maxAnimatedStickers';

interface LimitField { key: LimitKey; label: string; hint?: string; min: number; max: number | null }

/** The owner-only limits, with the ranges the server accepts. */
export function ownerLimitFields(settings: Pick<RealmOverviewSettings, 'mediaRemoveLimits' | 'theaterUploadHardMaxMb'>): LimitField[] {
  return [
    { key: 'mediaMaxMb', label: 'Media upload limit (MB)', min: 1, max: settings.mediaRemoveLimits ? null : 980,
      hint: settings.mediaRemoveLimits ? 'The hard limit is removed on this Realm.' : 'Up to 980 MB.' },
    { key: 'theaterUploadMaxMb', label: 'Theater upload limit (MB)', min: 1, max: settings.theaterUploadHardMaxMb || 10240,
      hint: `Up to ${settings.theaterUploadHardMaxMb || 10240} MB.` },
    { key: 'maxPins', label: 'Pinned messages per channel', min: 50, max: 1000 },
    { key: 'avatarMaxMb', label: 'Avatar upload limit (MB)', min: 1, max: 50 },
    { key: 'maxEmotes', label: 'Emote slots', min: 1, max: 500 },
    { key: 'maxAnimatedEmotes', label: 'Animated emote slots', min: 1, max: 500 },
    { key: 'maxStickers', label: 'Sticker slots', min: 1, max: 500 },
    { key: 'maxAnimatedStickers', label: 'Animated sticker slots', min: 1, max: 500 },
  ];
}

function rangeText(field: LimitField): string {
  return field.max === null ? `Use a whole number of at least ${field.min}.` : `Use a whole number from ${field.min} to ${field.max}.`;
}

/** The first problem with the form, or null when it can be saved. */
export function overviewFormError(
  form: { name: string; description: string; mentionAlias: string; limits: Partial<Record<LimitKey, string>> },
  fields: LimitField[],
): string | null {
  const name = form.name.trim();
  if (name.length < 2 || name.length > 50) return 'The Realm name must be 2 to 50 characters.';
  if (form.description.length > 200) return 'The description must be 200 characters or less.';
  const alias = form.mentionAlias.trim();
  if (alias.length < 2 || alias.length > 20) return 'The mention alias must be 2 to 20 characters.';
  for (const field of fields) {
    const raw = form.limits[field.key];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < field.min || (field.max !== null && value > field.max)) {
      return `${field.label}: ${rangeText(field)}`;
    }
  }
  return null;
}

const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/gif'];

function normalizeSettings(data: Partial<RealmOverviewSettings> | null | undefined): RealmOverviewSettings {
  const number = (value: unknown, fallback: number) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : fallback);
  return {
    name: typeof data?.name === 'string' ? data.name : '',
    description: typeof data?.description === 'string' ? data.description : '',
    registrationOpen: data?.registrationOpen !== false,
    mentionAlias: typeof data?.mentionAlias === 'string' ? data.mentionAlias : '@everyone',
    serverIcon: data?.serverIcon ?? null,
    serverBanner: data?.serverBanner ?? null,
    mediaMaxMb: number(data?.mediaMaxMb, 50),
    mediaRemoveLimits: data?.mediaRemoveLimits === true,
    theaterUploadMaxMb: number(data?.theaterUploadMaxMb, 2048),
    theaterUploadHardMaxMb: number(data?.theaterUploadHardMaxMb, 10240),
    maxPins: number(data?.maxPins, 300),
    avatarMaxMb: number(data?.avatarMaxMb, 10),
    maxEmotes: number(data?.maxEmotes, 100),
    maxAnimatedEmotes: number(data?.maxAnimatedEmotes, 50),
    maxStickers: number(data?.maxStickers, 100),
    maxAnimatedStickers: number(data?.maxAnimatedStickers, 50),
  };
}

/** Desktop's Overview tab: name, description, sign-ups, mention alias, icon and banner, and the owner's limits. */
export function OverviewSection({ serverId, realmUser }: { serverId: string | undefined; realmUser: RealmSettingsUser | null }) {
  const theme = useTheme();
  const getRealmApi = useRealmApi(serverId);
  const serverUrl = useServerStore((state) => (serverId ? state.byId(serverId)?.url : undefined));
  const mountedRef = useRef(true);
  const [settings, setSettings] = useState<RealmOverviewSettings | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mentionAlias, setMentionAlias] = useState('');
  const [registrationOpen, setRegistrationOpen] = useState(true);
  const [limits, setLimits] = useState<Partial<Record<LimitKey, string>>>({});
  const [version, setVersion] = useState<{ version?: string; gitHash?: string; buildInfo?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<'icon' | 'banner' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const isOwner = !!realmUser && !realmUser.viewAsRole && (!!realmUser.isOwner || realmUser.role === 'owner');

  useEffect(() => () => { mountedRef.current = false; }, []);

  const applySettings = useCallback((next: RealmOverviewSettings) => {
    setSettings(next);
    setName(next.name);
    setDescription(next.description);
    setMentionAlias(next.mentionAlias);
    setRegistrationOpen(next.registrationOpen);
    setLimits(Object.fromEntries(ownerLimitFields(next).map((field) => [field.key, String(next[field.key])])));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const realm = await getRealmApi();
      const { data } = await realm.api.get<Partial<RealmOverviewSettings>>('/api/admin/settings');
      if (!mountedRef.current || !realm.isCurrent()) return;
      applySettings(normalizeSettings(data));
      setError(null);
      try {
        const info = await realm.api.get<{ version?: string; gitHash?: string; buildInfo?: string }>('/api/server');
        if (mountedRef.current && realm.isCurrent() && info.data?.buildInfo) setVersion(info.data);
      } catch {
        // The version card is extra; leave it out if the Realm doesn't say.
      }
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not load Realm settings.'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [getRealmApi, applySettings]);

  useEffect(() => { void load(); }, [load]);

  const fields = settings ? ownerLimitFields(settings) : [];
  const formError = settings
    ? overviewFormError({ name, description, mentionAlias, limits: isOwner ? limits : {} }, fields)
    : null;
  const edited = () => setSaved(false);

  const save = async () => {
    if (!settings || saving || formError) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const realm = await getRealmApi();
      const body: Record<string, unknown> = {
        name: name.trim(),
        description: description.trim(),
        registrationOpen,
        mentionAlias: mentionAlias.trim(),
      };
      if (isOwner) {
        for (const field of fields) body[field.key] = Number(limits[field.key]);
      }
      const { data } = await realm.api.put<Partial<RealmOverviewSettings>>('/api/admin/settings', body);
      if (!mountedRef.current || !realm.isCurrent()) return;
      applySettings(normalizeSettings({ ...settings, ...(data ?? {}) }));
      setSaved(true);
    } catch (err) {
      if (mountedRef.current) setError(realmErrorMessage(err, err instanceof Error ? err.message : 'Could not save Realm settings.'));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const upload = async (kind: 'icon' | 'banner') => {
    if (uploading) return;
    const image = await pickImage(kind === 'icon' ? 'realm-icon' : 'realm-banner');
    if (!image || !mountedRef.current) return;
    if (!UPLOAD_TYPES.includes(image.mimeType)) {
      Alert.alert('Use a PNG, JPG or GIF image', 'This Realm only accepts those image types for its icon and banner.');
      return;
    }
    setUploading(kind);
    setError(null);
    try {
      const realm = await getRealmApi();
      const formData = new FormData();
      appendFormDataFile(formData, 'file', { uri: image.uri, name: image.name, type: image.mimeType });
      const { data } = await realm.api.post<{ serverIcon?: string | null; serverBanner?: string | null }>(
        kind === 'icon' ? '/api/admin/server-icon' : '/api/admin/server-banner',
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      );
      if (!mountedRef.current || !realm.isCurrent()) return;
      setSettings((current) => current && (kind === 'icon'
        ? { ...current, serverIcon: data?.serverIcon ?? null }
        : { ...current, serverBanner: data?.serverBanner ?? null }));
    } catch (err) {
      if (mountedRef.current) Alert.alert(`Could not upload the ${kind}`, realmErrorMessage(err, 'Please try again.'));
    } finally {
      if (mountedRef.current) setUploading(null);
    }
  };

  const confirmRemove = (kind: 'icon' | 'banner') => {
    Alert.alert(`Remove the Realm ${kind}?`, `Members will see the default ${kind} until you upload a new one.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setUploading(kind);
            try {
              const realm = await getRealmApi();
              await realm.api.delete(kind === 'icon' ? '/api/admin/server-icon' : '/api/admin/server-banner');
              if (!mountedRef.current || !realm.isCurrent()) return;
              setSettings((current) => current && (kind === 'icon' ? { ...current, serverIcon: null } : { ...current, serverBanner: null }));
            } catch (err) {
              if (mountedRef.current) Alert.alert(`Could not remove the ${kind}`, realmErrorMessage(err, 'Please try again.'));
            } finally {
              if (mountedRef.current) setUploading(null);
            }
          })();
        },
      },
    ]);
  };

  if (loading && !settings) {
    return <ActivityIndicator accessibilityLabel="Loading Realm settings" color={theme.colors.accent} style={styles.spinner} />;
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

  const assetRow = (kind: 'icon' | 'banner') => {
    const path = kind === 'icon' ? settings.serverIcon : settings.serverBanner;
    const uri = resolveMediaUrl(path, serverUrl);
    const label = kind === 'icon' ? 'Realm icon' : 'Realm banner';
    const busy = uploading === kind;
    return (
      <View style={styles.assetBlock}>
        <Text variant="bodySmall" weight="600">{label}</Text>
        {uri ? (
          <Image source={{ uri }} accessibilityLabel={`Current ${label.toLowerCase()}`}
            style={kind === 'icon' ? styles.iconPreview : styles.bannerPreview} resizeMode="cover" />
        ) : (
          <Text variant="caption" color={theme.colors.text3}>{`No ${kind} yet.`}</Text>
        )}
        <View style={styles.row}>
          <Pressable haptic accessibilityRole="button" accessibilityLabel={`Upload ${label.toLowerCase()}`} disabled={!!uploading}
            onPress={() => void upload(kind)} style={[styles.smallButton, { backgroundColor: theme.colors.bgElev2, opacity: uploading ? 0.55 : 1 }]}>
            {busy ? <ActivityIndicator color={theme.colors.text} /> : <Text variant="bodySmall" weight="600">Upload</Text>}
          </Pressable>
          <Pressable haptic accessibilityRole="button" accessibilityLabel={`Remove ${label.toLowerCase()}`} disabled={!!uploading || !path}
            onPress={() => confirmRemove(kind)}
            style={[styles.smallButton, { backgroundColor: theme.colors.bgElev2, opacity: uploading || !path ? 0.55 : 1 }]}>
            <Text variant="bodySmall" weight="600" color={theme.colors.danger}>Remove</Text>
          </Pressable>
        </View>
        <Text variant="caption" color={theme.colors.text3}>
          {kind === 'icon' ? 'PNG, JPG or GIF, up to 10 MB. A square image works best.' : 'PNG, JPG or GIF, up to 10 MB. A wide 8:3 image works best.'}
        </Text>
      </View>
    );
  };

  return (
    <View style={styles.body}>
      {version ? (
        <View style={[cardStyle, styles.versionCard]}>
          <Info size={18} color={theme.colors.accent} />
          <View style={styles.flex}>
            <Text variant="bodySmall" weight="600">Realm version</Text>
            <Text variant="caption" color={theme.colors.text2}>
              {`Version ${version.version ?? 'unknown'} · ${version.gitHash ?? 'unknown'}`}
            </Text>
            <Text variant="caption" color={theme.colors.text3}>{`Build ${version.buildInfo}`}</Text>
          </View>
        </View>
      ) : null}

      <View style={cardStyle}>
        <Text variant="bodySmall" weight="600">Realm name</Text>
        <TextInput value={name} onChangeText={(value) => { setName(value); edited(); }} maxLength={50}
          accessibilityLabel="Realm name" placeholder="My Realm" placeholderTextColor={theme.colors.text3} style={fieldStyle} />
        <Text variant="caption" color={theme.colors.text3}>2 to 50 characters.</Text>

        <Text variant="bodySmall" weight="600" style={styles.fieldGap}>Description</Text>
        <TextInput value={description} onChangeText={(value) => { setDescription(value); edited(); }} maxLength={200} multiline
          accessibilityLabel="Realm description" placeholder="What this Realm is about" placeholderTextColor={theme.colors.text3}
          style={[fieldStyle, styles.multiline]} />
        <Text variant="caption" color={theme.colors.text3}>{`${description.length}/200`}</Text>

        <Text variant="bodySmall" weight="600" style={styles.fieldGap}>Mention alias</Text>
        <TextInput value={mentionAlias} onChangeText={(value) => { setMentionAlias(value); edited(); }} maxLength={20}
          accessibilityLabel="Mention alias" placeholder="@everyone" placeholderTextColor={theme.colors.text3}
          autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
        <Text variant="caption" color={theme.colors.text3}>What members type to mention everyone. 2 to 20 characters.</Text>

        <View style={[styles.row, styles.fieldGap]}>
          <View style={styles.flex}>
            <Text variant="bodySmall" weight="600">Allow new registrations</Text>
            <Text variant="caption" color={theme.colors.text3}>New people can create an account on this Realm.</Text>
          </View>
          <Switch value={registrationOpen} onValueChange={(value) => { setRegistrationOpen(value); edited(); }}
            accessibilityLabel="Allow new registrations" trackColor={{ true: theme.colors.accent }} />
        </View>
      </View>

      <View style={cardStyle}>
        <Text variant="subtitle">Branding</Text>
        {assetRow('icon')}
        {assetRow('banner')}
      </View>

      {isOwner ? (
        <View style={cardStyle}>
          <Text variant="subtitle">Owner limits</Text>
          <Text variant="caption" color={theme.colors.text3}>Only the Realm owner can change these.</Text>
          {fields.map((field) => (
            <View key={field.key} style={styles.limitField}>
              <Text variant="bodySmall" weight="600">{field.label}</Text>
              <TextInput value={limits[field.key] ?? ''} keyboardType="number-pad" maxLength={6} accessibilityLabel={field.label}
                onChangeText={(value) => { setLimits((current) => ({ ...current, [field.key]: value.replace(/\D/g, '') })); edited(); }}
                style={fieldStyle} />
              <Text variant="caption" color={theme.colors.text3}>{field.hint ?? rangeText(field)}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {formError ? <Text variant="bodySmall" color={theme.colors.danger}>{formError}</Text> : null}
      {error ? <Text variant="bodySmall" color={theme.colors.danger}>{error}</Text> : null}
      {saved ? <Text variant="bodySmall" color={theme.colors.online}>Realm settings saved.</Text> : null}
      <Pressable haptic accessibilityRole="button" accessibilityLabel="Save Realm settings" disabled={saving || !!formError}
        onPress={() => void save()}
        style={[styles.button, { backgroundColor: theme.colors.accent, opacity: saving || formError ? 0.55 : 1 }]}>
        {saving ? <ActivityIndicator color={theme.colors.textOnAccent} />
          : <Text variant="bodySmall" weight="600" color={theme.colors.textOnAccent}>Save changes</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  spinner: { marginTop: 24 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 6 },
  versionCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  fieldGap: { marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  assetBlock: { gap: 6, marginTop: 6 },
  iconPreview: { width: 64, height: 64, borderRadius: 16 },
  bannerPreview: { width: '100%', aspectRatio: 8 / 3, borderRadius: 12 },
  smallButton: { minHeight: 40, minWidth: 88, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  limitField: { gap: 4, marginTop: 6 },
  button: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  flex: { flex: 1 },
});
