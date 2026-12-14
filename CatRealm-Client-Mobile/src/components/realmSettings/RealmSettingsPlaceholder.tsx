import { StyleSheet, View } from 'react-native';
import { Text } from '@/components';
import { useTheme } from '@/theme';
import type { RealmSettingsNavItem } from './realmSettingsSections';

/** Stands in for a Realm settings tab that has not been built for mobile yet. */
export function RealmSettingsPlaceholder({ item }: { item: RealmSettingsNavItem }) {
  const theme = useTheme();
  const { Icon } = item;
  return (
    <View
      accessibilityLabel={`${item.label} is not available on mobile yet`}
      style={[styles.card, { backgroundColor: theme.colors.bgElev1, borderColor: theme.colors.lineSoft }]}
    >
      <Icon size={28} color={theme.colors.text3} />
      <Text variant="subtitle">Coming to mobile</Text>
      <Text variant="bodySmall" color={theme.colors.text2} style={styles.center}>
        {item.label} can be managed from the CatRealm desktop or web app for now.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 24, gap: 10, alignItems: 'center' },
  center: { textAlign: 'center' },
});
