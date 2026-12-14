import { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { SafeAreaView } from '@/components/SafeAreaView';
import { Pressable, Text } from '@/components';
import { AccountClaimSection } from '@/components/realmSettings/AccountClaimSection';
import { AuditLogSection } from '@/components/realmSettings/AuditLogSection';
import { ExpressionsSection } from '@/components/realmSettings/ExpressionsSection';
import { InvitesSection } from '@/components/realmSettings/InvitesSection';
import { MembersSection } from '@/components/realmSettings/MembersSection';
import { ModerationSection } from '@/components/realmSettings/ModerationSection';
import { OverviewSection } from '@/components/realmSettings/OverviewSection';
import { RealmSettingsPlaceholder } from '@/components/realmSettings/RealmSettingsPlaceholder';
import {
  normalizeRealmSettingsSection,
  realmSettingsNavItems,
  type RealmSettingsNavItem,
  type RealmSettingsSection,
  type RealmSettingsUser,
} from '@/components/realmSettings/realmSettingsSections';
import { useDeviceLayout } from '@/hooks/useDeviceLayout';
import { useTopBarPadding } from '@/hooks/useTopBarPadding';
import { createApi } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useServerStore } from '@/stores/serverStore';
import { useTheme } from '@/theme';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ServerSettings() {
  const params = useLocalSearchParams<{ serverId: string | string[]; section?: string | string[] }>();
  const serverId = firstParam(params.serverId);
  const requestedSection = normalizeRealmSettingsSection(firstParam(params.section));
  const accountId = useAuthStore((state) => state.user?.id);
  const serverUrl = useServerStore((state) => state.servers.find((entry) => entry.id === serverId)?.url);
  // Remount on account or Realm changes so nothing typed for one Realm leaks into another.
  return (
    <RealmSettingsShell
      key={JSON.stringify([accountId, serverId, serverUrl])}
      serverId={serverId}
      requestedSection={requestedSection}
    />
  );
}

/** Loads the signed-in user's permissions on this Realm, to decide which tabs to show. */
function useRealmSettingsUser(serverId: string | undefined) {
  const server = useServerStore((state) => state.servers.find((entry) => entry.id === serverId));
  const refreshRealmToken = useServerStore((state) => state.refreshCentralRealmToken);
  const isCentral = useAuthStore((state) => state.user?.accountType === 'central');
  const authToken = useAuthStore((state) => state.token);
  const realmToken = isCentral ? server?.token : authToken;
  const [realmUser, setRealmUser] = useState<RealmSettingsUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!server) { setLoading(false); return; }
      setLoading(true);
      try {
        let token = realmToken;
        if (!token && isCentral) token = await refreshRealmToken(server.id) ?? '';
        if (!token) throw new Error('Not signed in to this Realm.');
        const { data } = await createApi(server.url, token).get<{ user?: RealmSettingsUser }>('/api/auth/me');
        if (!cancelled) setRealmUser(data?.user ?? null);
      } catch {
        // Without permissions only Account Claim shows; the Realm decides the rest.
        if (!cancelled) setRealmUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [server, realmToken, isCentral, refreshRealmToken]);

  return { realmUser, loading };
}

/** The tab's content; tabs not built for mobile yet show a placeholder. */
function renderSection(item: RealmSettingsNavItem, serverId: string | undefined, realmUser: RealmSettingsUser | null) {
  switch (item.id) {
    case 'overview': return <OverviewSection serverId={serverId} realmUser={realmUser} />;
    case 'members': return <MembersSection serverId={serverId} realmUser={realmUser} />;
    case 'moderation': return <ModerationSection serverId={serverId} />;
    case 'auditLog': return <AuditLogSection serverId={serverId} realmUser={realmUser} />;
    case 'invites': return <InvitesSection serverId={serverId} realmUser={realmUser} />;
    case 'expressions': return <ExpressionsSection serverId={serverId} realmUser={realmUser} />;
    default: return <RealmSettingsPlaceholder item={item} />;
  }
}

function RealmSettingsShell({ serverId, requestedSection }: {
  serverId: string | undefined;
  requestedSection: RealmSettingsSection | null;
}) {
  const router = useRouter();
  const theme = useTheme();
  const topBarPadding = useTopBarPadding(12);
  const { isTablet } = useDeviceLayout();
  const serverName = useServerStore((state) => state.servers.find((entry) => entry.id === serverId)?.name);
  const { realmUser, loading } = useRealmSettingsUser(serverId);
  const navItems = realmSettingsNavItems(realmUser);
  // Phones open on the tab list (null); tablets always show a tab beside the list.
  const [selected, setSelected] = useState<RealmSettingsSection | null>(requestedSection);
  const selectedAllowed = selected !== null && navItems.some((item) => item.id === selected);
  // While permissions load, keep a deep-linked tab selected and show a spinner in it.
  const activeSection: RealmSettingsSection | null = selectedAllowed || (selected !== null && loading)
    ? selected
    : isTablet ? 'accountClaim' : null;
  const activeItem = navItems.find((item) => item.id === activeSection) ?? null;
  const showingList = !isTablet && activeSection === null;

  const goBack = () => {
    if (!isTablet && activeSection !== null) setSelected(null);
    else router.back();
  };

  useEffect(() => {
    if (isTablet || activeSection === null) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelected(null);
      return true;
    });
    return () => subscription.remove();
  }, [isTablet, activeSection]);

  const renderNavRow = (item: RealmSettingsNavItem) => {
    const active = isTablet && item.id === activeSection;
    const { Icon } = item;
    return (
      <Pressable
        key={item.id}
        haptic
        onPress={() => setSelected(item.id)}
        accessibilityRole={isTablet ? 'tab' : 'button'}
        accessibilityState={isTablet ? { selected: active } : undefined}
        accessibilityLabel={item.label}
        style={[
          isTablet ? styles.sideItem : styles.listRow,
          isTablet
            ? { backgroundColor: active ? theme.colors.accent + '24' : 'transparent' }
            : { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft },
        ]}
      >
        <Icon size={isTablet ? 17 : 20} color={active ? theme.colors.accent : theme.colors.text2} />
        <View style={{ flex: 1 }}>
          <Text variant={isTablet ? 'bodySmall' : 'body'} weight={active ? '600' : undefined}
            color={active ? theme.colors.accent : theme.colors.text} numberOfLines={1}>
            {item.label}
          </Text>
          {!isTablet ? (
            <Text variant="caption" color={theme.colors.text3} numberOfLines={2}>{item.description}</Text>
          ) : null}
        </View>
        {!isTablet ? <ChevronRight size={18} color={theme.colors.text3} /> : null}
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bgApp }} edges={['top']}>
      <View style={[styles.header, topBarPadding]}>
        <Pressable haptic accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} style={styles.back}>
          <ChevronLeft size={24} color={theme.colors.text2} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text variant="display" numberOfLines={1}>{serverName ?? 'Realm settings'}</Text>
          <Text variant="caption" color={theme.colors.text3}>
            {!showingList && activeItem ? activeItem.label : 'Realm settings'}
          </Text>
        </View>
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.columns}>
          {isTablet ? (
            <ScrollView
              style={[styles.sideNav, { borderRightColor: theme.colors.lineSoft }]}
              contentContainerStyle={styles.sideNavContent}
              keyboardShouldPersistTaps="handled"
            >
              {navItems.map(renderNavRow)}
              {loading ? <ActivityIndicator accessibilityLabel="Loading Realm permissions" color={theme.colors.accent} style={styles.navSpinner} /> : null}
            </ScrollView>
          ) : null}
          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {showingList ? (
              <>
                {navItems.map(renderNavRow)}
                {loading ? <ActivityIndicator accessibilityLabel="Loading Realm permissions" color={theme.colors.accent} style={styles.navSpinner} /> : null}
              </>
            ) : activeItem ? (
              <Text variant="bodySmall" color={theme.colors.text2}>{activeItem.description}</Text>
            ) : null}
            {/* Account Claim stays mounted so recovery codes survive a trip to another tab. */}
            <View style={activeSection === 'accountClaim' ? undefined : styles.hidden}>
              <AccountClaimSection serverId={serverId} />
            </View>
            {activeSection !== null && activeSection !== 'accountClaim' ? (
              activeItem ? renderSection(activeItem, serverId, realmUser)
                : <ActivityIndicator color={theme.colors.accent} />
            ) : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12, gap: 4 },
  back: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  columns: { flex: 1, flexDirection: 'row' },
  sideNav: { width: 240, flexGrow: 0, borderRightWidth: StyleSheet.hairlineWidth },
  sideNavContent: { padding: 12, gap: 2 },
  sideItem: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, borderRadius: 10 },
  listRow: {
    flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64,
    paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth,
  },
  navSpinner: { marginTop: 8 },
  body: { padding: 16, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center', paddingBottom: 48 },
  hidden: { display: 'none' },
});
