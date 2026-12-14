import { useState, useEffect } from 'react';
import { View, TextInput, StyleSheet, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/theme';
import { AuthCard, AuthScreenHeader, AuthScreenShell, Text, Pressable } from '@/components';
import { useAuthStore } from '@/stores/authStore';

export default function LocalLoginScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const { accountChoice: routeChoice } = useLocalSearchParams<{ accountChoice?: string }>();
  const [username, setUsername] = useState('');
  const [credential, setCredential] = useState('');
  const [method, setMethod] = useState<'password' | 'totp'>('password');
  const [mixedChoice, setMixedChoice] = useState<'local' | 'central_fallback'>(
    routeChoice === 'central_fallback' ? 'central_fallback' : 'local',
  );

  const localLogin = useAuthStore((s) => s.localLogin);
  const serverInfo = useAuthStore((s) => s.serverInfo);
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const loading = useAuthStore((s) => s.loading);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const totpAvailable = !!(serverInfo?.localTotpAuth || serverInfo?.accountClaimTotpAuth) && !!serverUrl?.startsWith('https://');
  const effectiveMethod = totpAvailable ? method : 'password';
  const accountChoice = serverInfo?.mode === 'central_only' ? 'central_fallback'
    : serverInfo?.mode === 'decentral_only' ? 'local' : mixedChoice;

  useEffect(() => {
    setMixedChoice(routeChoice === 'central_fallback' ? 'central_fallback' : 'local');
  }, [routeChoice]);

  useEffect(() => {
    if (token && user) router.replace('/(app)/(tabs)/home');
  }, [token, user, router]);

  const handleSignIn = () => {
    if (!username.trim() || !credential) return;
    clearError();
    void localLogin(username.trim(), credential, effectiveMethod, accountChoice);
  };

  return (
    <AuthScreenShell>
      <AuthScreenHeader
        title={serverInfo?.name || 'CatRealm'}
        subtitle={t('auth.localAccount')}
        backLabel={t('auth.differentServer')}
        onBack={() => router.replace('/(auth)/connect-server')}
      />

      <AuthCard>
          {serverInfo?.mode === 'mixed' ? <View style={{ flexDirection: 'row', gap: 12, marginBottom: theme.spacing.md }}>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: accountChoice === 'local' }}
              onPress={() => { setMixedChoice('local'); setCredential(''); clearError(); }}>
              <Text variant="bodySmall" color={accountChoice === 'local' ? theme.colors.accent : theme.colors.text3}>Local account</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: accountChoice === 'central_fallback' }}
              onPress={() => { setMixedChoice('central_fallback'); setCredential(''); clearError(); }}>
              <Text variant="bodySmall" color={accountChoice === 'central_fallback' ? theme.colors.accent : theme.colors.text3}>Central fallback</Text>
            </Pressable>
          </View> : null}
          {accountChoice === 'central_fallback' ? <Text variant="bodySmall" color={theme.colors.text2} style={{ marginBottom: theme.spacing.md }}>
            Sign in to your Central-linked Realm account with its enrolled Realm-local credential.
          </Text> : null}
          {totpAvailable ? <View style={{ flexDirection: 'row', gap: 12, marginBottom: theme.spacing.md }}>
            <Pressable onPress={() => { setMethod('password'); setCredential(''); clearError(); }}>
              <Text variant="bodySmall" color={method === 'password' ? theme.colors.accent : theme.colors.text3}>Password</Text>
            </Pressable>
            <Pressable onPress={() => { setMethod('totp'); setCredential(''); clearError(); }}>
              <Text variant="bodySmall" color={method === 'totp' ? theme.colors.accent : theme.colors.text3}>Authenticator code</Text>
            </Pressable>
          </View> : null}
          <View>
            <TextInput
              value={username}
              onChangeText={setUsername}
              placeholder={t('auth.usernamePlaceholder')}
              placeholderTextColor={theme.colors.text3}
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="username"
              autoComplete="username"
              returnKeyType="next"
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.bgElev2,
                  color: theme.colors.text,
                  borderRadius: theme.radius.md,
                  borderColor: error ? theme.colors.danger : theme.colors.line,
                  marginBottom: theme.spacing.sm,
                },
              ]}
            />

            <TextInput
              value={credential}
              onChangeText={setCredential}
              placeholder={effectiveMethod === 'totp' ? 'Six-digit or recovery code' : t('auth.passwordPlaceholder')}
              placeholderTextColor={theme.colors.text3}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={effectiveMethod === 'password'}
              keyboardType="default"
              textContentType={effectiveMethod === 'totp' ? 'oneTimeCode' : 'password'}
              autoComplete={effectiveMethod === 'totp' ? 'sms-otp' : 'current-password'}
              returnKeyType="go"
              onSubmitEditing={handleSignIn}
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.bgElev2,
                  color: theme.colors.text,
                  borderRadius: theme.radius.md,
                  borderColor: error ? theme.colors.danger : theme.colors.line,
                },
              ]}
            />

            {error ? (
              <Text variant="bodySmall" color={theme.colors.danger} style={{ marginTop: theme.spacing.sm }}>
                {error}
              </Text>
            ) : null}
          </View>

          <Pressable
            haptic
            onPress={handleSignIn}
            disabled={loading || !username.trim() || !credential}
            style={[
              styles.btn,
              {
                backgroundColor:
                  loading || !username.trim() || !credential
                    ? theme.colors.bgElev3
                    : theme.colors.accent,
                borderRadius: theme.radius.lg,
              },
            ]}
          >
            {loading ? (
              <ActivityIndicator color={theme.colors.textOnAccent} />
            ) : (
              <Text
                variant="subtitle"
                color={
                  loading || !username.trim() || !credential
                    ? theme.colors.text3
                    : theme.colors.textOnAccent
                }
              >
                {t('auth.signIn')}
              </Text>
            )}
          </Pressable>

          {serverInfo?.registrationOpen && serverInfo.mode !== 'central_only' ? (
            <Pressable minHit={32} onPress={() => router.push('/(auth)/local-register')}>
              <Text variant="caption" color={theme.colors.text3}>
                {t('auth.createLocalLink')}
              </Text>
            </Pressable>
          ) : null}

          {serverInfo?.mode === 'mixed' || serverInfo?.mode === 'central_only' ? (
            <Pressable minHit={32} onPress={() => router.push('/(auth)/central-login')}>
              <Text variant="caption" color={theme.colors.text3}>
                {t('auth.signInCentral')}
              </Text>
            </Pressable>
          ) : null}
      </AuthCard>
    </AuthScreenShell>
  );
}

const styles = StyleSheet.create({
  input: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    borderWidth: 1,
  },
  btn: {
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
