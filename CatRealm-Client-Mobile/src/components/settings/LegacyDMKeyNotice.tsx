import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '@/components';
import { getLegacyPlaintextConversationSecretCount } from '@/lib/dmSecretStorage';
import { useTheme } from '@/theme';

export function LegacyDMKeyNotice() {
  const theme = useTheme();
  const [entries, setEntries] = useState(0);

  useEffect(() => {
    let current = true;
    void getLegacyPlaintextConversationSecretCount()
      .then(count => { if (current) setEntries(count); })
      .catch(() => {});
    return () => { current = false; };
  }, []);

  if (entries === 0) return null;
  return (
    <View style={{
      marginHorizontal: theme.spacing.lg,
      marginBottom: theme.spacing.md,
      padding: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.danger,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.colors.bgElev1,
      gap: 6,
    }}>
      <Text variant="bodySmall" color={theme.colors.danger}>
        {entries} old plaintext DM key {entries === 1 ? 'entry' : 'entries'} on this installation
      </Text>
      <Text variant="bodySmall" color={theme.colors.text2}>
        These old copies may belong to another account. CatRealm keeps them for recovery, but will not use or delete them automatically. Check older DMs under each account before removing this app’s data.
      </Text>
    </View>
  );
}
