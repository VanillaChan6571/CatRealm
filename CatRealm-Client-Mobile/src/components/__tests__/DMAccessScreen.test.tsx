import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import DMScreen from '../../../app/(app)/dm/[conversationId]';
import { useDMStore } from '@/stores/dmStore';
import type { DMConversation } from '@/types';

const mockFetchDMKeyManifest = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ conversationId: 'dm' }),
  useRouter: () => ({ back: jest.fn() }),
}));
jest.mock('expo-router/react-navigation', () => ({
  useIsFocused: () => true,
  useFocusEffect: (effect: () => () => void) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true, default: { View: require('react-native').View }, FadeIn: { duration: () => undefined },
}));
jest.mock('lucide-react-native', () => ({ Lock: 'Icon', ShieldAlert: 'Icon' }));
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, spacing: {}, radius: {} }) }));
jest.mock('@/hooks/useTopBarPadding', () => ({ useTopBarPadding: () => ({}) }));
jest.mock('@/hooks/useComposerKeyboardInset', () => ({ useComposerKeyboardInset: () => 0 }));
jest.mock('@/hooks/useDeviceLayout', () => ({ useDeviceLayout: () => ({ isTablet: false }) }));
jest.mock('@/components/SafeAreaView', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@/components', () => {
  const { createElement } = require('react');
  const { Text, TextInput, Pressable, View } = require('react-native');
  return {
    Text, Pressable, Avatar: View, SwipeSidebarContainer: View,
    MobileComposer: ({ placeholder }: { placeholder: string }) => createElement(TextInput, { placeholder }),
    IconBtn: () => null,
    Sheet: () => null,
    MessageActionSheet: () => null,
    MessageReactionsSheet: () => null,
    SafetyReportSheet: () => null,
    DMSearchSheet: () => null,
  };
});
jest.mock('@/components/DMRequestBanner', () => ({ DMRequestBanner: () => null }));
jest.mock('@/components/DMKeyRecoveryPanel', () => ({ DMKeyRecoveryPanel: () => null }));
jest.mock('@/components/DMV3UpgradeBanner', () => ({ DMV3UpgradeBanner: () => null }));
jest.mock('@/components/SecureDMAttachments', () => ({ SecureDMAttachments: () => null }));
jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://central.invalid' }));
jest.mock('@/lib/socket', () => ({ getSocket: () => null }));
jest.mock('@/lib/expressionCache', () => ({ useExpressionLookup: () => null }));
jest.mock('@/lib/imageCache', () => ({ centralScope: () => 'central' }));
jest.mock('@/lib/deviceIdentity', () => ({ getLocalDeviceId: async () => 'device' }));
jest.mock('@/lib/dmKeyStore', () => ({
  fetchDMKeyManifest: (...args: unknown[]) => mockFetchDMKeyManifest(...args),
  deriveDMEncryptionState: () => 'synced',
  loadConversationSecretForCurrentDevice: async () => 'secret',
  areAllKeyHoldersBlocked: () => false,
}));
jest.mock('@/lib/safetyReporting', () => ({ safetyHiddenArtifactKeys: () => [] }));
jest.mock('@/stores/dmStore', () => ({ useDMStore: require('zustand').create(() => ({})) }));
jest.mock('@/stores/authStore', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'alice', accountType: 'central' } }),
}));
jest.mock('@/stores/presenceStore', () => ({ usePresenceStore: (select: (state: unknown) => unknown) => select({ centralByUserId: {} }) }));
jest.mock('@/stores/blockedUsersStore', () => ({ useBlockedUsersStore: (select: (state: unknown) => unknown) => select({ blockedUsers: new Set() }) }));
jest.mock('@/stores/pushSettingsStore', () => ({ usePushSettingsStore: (select: (state: unknown) => unknown) => select({ isMuted: () => false }) }));
jest.mock('@/stores/callStore', () => ({ useCallStore: () => jest.fn() }));

const conversation: DMConversation = {
  id: 'dm', otherUserId: 'bob', otherUsername: 'Bob', otherAvatar: null, lastMessageAt: 0, unreadCount: 0,
};
const fetchMessages = jest.fn<Promise<void>, [string]>();
const markAsRead = jest.fn<Promise<void>, [string]>();

beforeEach(() => {
  mockFetchDMKeyManifest.mockReset().mockResolvedValue({
    activeKeyVersion: 1, activeSuite: 'v2', devices: [{ id: 'device', userId: 'alice', dmTrustState: 'trusted' }],
  });
  fetchMessages.mockReset().mockResolvedValue(undefined);
  markAsRead.mockClear().mockResolvedValue(undefined);
  useDMStore.setState({
    conversations: [conversation], messages: {}, latestPageStatus: {}, loading: {}, hasMore: { dm: false },
    oldestCursor: {}, activeConversationId: null, typingByConversation: {}, pinsByConversation: {},
    fetchMessages, markAsRead, fetchPins: jest.fn(async () => {}), releaseMessages: jest.fn(),
    setActiveConversationId: (activeConversationId) => useDMStore.setState({ activeConversationId }),
  });
});

test.each([
  ['v2', 1, 'E2EE'],
  ['v3', 2, 'E2EE - V3'],
])('a synced %s DM uses the correct header badge', async (activeSuite, activeKeyVersion, label) => {
  mockFetchDMKeyManifest.mockResolvedValue({
    activeSuite, activeKeyVersion, devices: [{ id: 'device', userId: 'alice', dmTrustState: 'trusted' }],
  });
  fetchMessages.mockImplementation(async () => useDMStore.setState({ latestPageStatus: { dm: 'ready' } }));
  const screen = await render(<DMScreen />);

  await waitFor(() => expect(screen.getByText(label)).toBeTruthy());
  expect(screen.queryByText(label === 'E2EE' ? 'E2EE - V3' : 'E2EE')).toBeNull();
}, 15_000);

test('a locked V3 DM keeps the locked header badge', async () => {
  mockFetchDMKeyManifest.mockResolvedValue({
    activeSuite: 'v3', activeKeyVersion: 2,
    devices: [{ id: 'device', userId: 'alice', dmTrustState: 'untrusted' }],
  });
  const screen = await render(<DMScreen />);

  await waitFor(() => expect(screen.getByText('Locked')).toBeTruthy());
  expect(screen.queryByText('E2EE - V3')).toBeNull();
});

test('the opening page stays centered until DM history is ready, then mounts the composer', async () => {
  let finishHistory!: () => void;
  const pendingHistory = new Promise<void>((resolve) => { finishHistory = resolve; });
  fetchMessages.mockImplementation(async () => {
    useDMStore.setState({ loading: { dm: true } });
    await pendingHistory;
    useDMStore.setState({ latestPageStatus: { dm: 'ready' }, loading: { dm: false } });
  });
  const screen = await render(<DMScreen />);
  await waitFor(() => expect(fetchMessages).toHaveBeenCalledWith('dm'));
  const title = screen.getByRole('header', { name: 'chat.openingEncryptedDm' });
  const centeredBodies = screen.container.queryAll(({ props }) => {
    const style = StyleSheet.flatten(props.contentContainerStyle ?? props.style);
    return style?.flexGrow === 1 && style.justifyContent === 'center';
  });
  expect(centeredBodies).toHaveLength(1);
  expect(centeredBodies[0].queryAll((instance) => instance === title)).toHaveLength(1);
  expect(screen.queryByPlaceholderText('chat.messagePlaceholder')).toBeNull();
  expect(markAsRead).not.toHaveBeenCalled();

  await act(async () => finishHistory());
  expect(screen.queryByRole('header', { name: 'chat.openingEncryptedDm' })).toBeNull();
  expect(screen.getByPlaceholderText('chat.messagePlaceholder')).toBeTruthy();
  expect(markAsRead).toHaveBeenCalledWith('dm');
});

test('a history load error keeps the composer hidden and offers a retry', async () => {
  fetchMessages.mockImplementationOnce(async () => useDMStore.setState({ latestPageStatus: { dm: 'error' } }));
  fetchMessages.mockImplementationOnce(async () => useDMStore.setState({ latestPageStatus: { dm: 'ready' } }));
  const screen = await render(<DMScreen />);
  await waitFor(() => expect(screen.getByRole('header', { name: 'chat.dmHistoryLoadError' })).toBeTruthy());
  expect(screen.queryByPlaceholderText('chat.messagePlaceholder')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'chat.retryDmHistory' }));
  expect(fetchMessages).toHaveBeenCalledTimes(2);
  expect(screen.getByPlaceholderText('chat.messagePlaceholder')).toBeTruthy();
});

test('a settled failure to decrypt the active history keeps recovery on its own page', async () => {
  fetchMessages.mockImplementation(async () => useDMStore.setState({
    latestPageStatus: { dm: 'ready' },
    messages: { dm: [{
      id: 'failed', conversationId: 'dm', senderId: 'bob', recipientId: 'alice', text: '', createdAt: 1,
      messageType: 'system', systemType: 'decrypt_failed', systemData: { keyVersion: 1, encryptedVersion: 2 },
      attachments: null, nsfwTags: [], delivered: true, read: false,
    }] },
  }));
  const screen = await render(<DMScreen />);
  await waitFor(() => expect(screen.getByRole('header', { name: 'DM key recovery' })).toBeTruthy());
  expect(screen.queryByPlaceholderText('chat.messagePlaceholder')).toBeNull();
  expect(markAsRead).not.toHaveBeenCalled();
});
