import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import ServerSettings from '../../../app/(app)/server/[serverId]/settings';

let mockServerId = 'one';
let mockSection: string | undefined = 'accountClaim';
let mockRealmUser: Record<string, unknown> | undefined;
const mockBack = jest.fn();
let mockStepUpPost = jest.fn(async (): Promise<void> => {});
const mockClaimPost = jest.fn(async () => ({}));
const mockAssertion = jest.fn(async () => 'claim-assertion');
const mockServers = [
  { id: 'one', name: 'First Realm', url: 'https://one.invalid', token: 'token-one' },
  { id: 'two', name: 'Second Realm', url: 'https://two.invalid', token: 'token-two' },
];
const mockServerState = {
  servers: mockServers,
  channels: {},
  refreshCentralRealmToken: jest.fn(async () => null),
  byId: (id: string) => mockServers.find((server) => server.id === id),
};
const mockAuthState = { user: { id: 'central-user', accountType: 'central' }, token: 'central-token' };

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ serverId: mockServerId, section: mockSection }),
  useRouter: () => ({ back: mockBack }),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('lucide-react-native', () => ({
  ChevronLeft: 'Icon', ChevronRight: 'Icon', Bot: 'Icon', Clapperboard: 'Icon', Download: 'Icon', Gavel: 'Icon',
  Home: 'Icon', Info: 'Icon', Link: 'Icon', ScrollText: 'Icon', Shield: 'Icon', ShieldCheck: 'Icon', SmilePlus: 'Icon',
  Sparkles: 'Icon', Users: 'Icon', Webhook: 'Icon',
}));
jest.mock('@/lib/pickImage', () => ({ pickImage: jest.fn(async () => null) }));
jest.mock('@/hooks/useDeviceLayout', () => ({ useDeviceLayout: () => ({ isTablet: false }) }));
jest.mock('@/components/SafeAreaView', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@/components', () => {
  const RN = require('react-native');
  return { Text: RN.Text, Pressable: RN.Pressable };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  bgApp: '#111', bgElev1: '#222', bgElev2: '#333', text: '#fff', text2: '#ddd', text3: '#aaa',
  textOnAccent: '#fff', accent: '#659', online: '#0f0', danger: '#f00', lineSoft: '#444',
} }) }));
jest.mock('@/hooks/useTopBarPadding', () => ({ useTopBarPadding: () => ({ paddingTop: 0 }) }));
jest.mock('@/components/BottomDock', () => ({ loadRealmChannels: jest.fn() }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({ isCurrent: () => true }) }));
jest.mock('@/lib/api', () => ({
  createAuthenticatedApi: () => ({ post: mockStepUpPost }),
  createApi: (_url: string) => ({
    get: async (path: string) => ({ data: path === '/api/server'
      ? { accountClaimTotpAuth: true }
      : path === '/api/auth/me' ? { user: mockRealmUser }
      : { accountType: 'central', realmUsername: 'central-user', centralLinked: true,
        localMethod: null, canClaimLocal: true, canEnrollLocal: true } }),
    post: mockClaimPost,
  }),
}));
jest.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: unknown) => unknown) => selector(mockAuthState), {
    getState: () => mockAuthState,
  }),
}));
jest.mock('@/stores/serverStore', () => ({
  useServerStore: Object.assign((selector: (state: unknown) => unknown) => selector(mockServerState), {
    getState: () => mockServerState,
  }),
  getRealmAssertion: mockAssertion,
}));
jest.mock('@/stores/messageStore', () => ({ useMessageStore: { getState: () => ({ reset: jest.fn() }) } }));
jest.mock('@/stores/channelStore', () => ({ useChannelStore: { setState: jest.fn() } }));
jest.mock('@/stores/presenceStore', () => ({ usePresenceStore: { setState: jest.fn() } }));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  mockServerId = 'one';
  mockSection = 'accountClaim';
  mockRealmUser = undefined;
  mockBack.mockClear();
  mockStepUpPost = jest.fn(async (): Promise<void> => {});
  mockClaimPost.mockClear();
  mockAssertion.mockClear();
});
afterEach(async () => { await cleanup(); });

test('switching Realms clears all previously entered account-claim credentials', async () => {
  const screen = await render(<ServerSettings />);
  await waitFor(() => expect(screen.getByLabelText('Existing local account credential')).toBeTruthy());
  const credential = screen.getByLabelText('Existing local account credential');
  await fireEvent.changeText(credential, 'first-realm-secret');
  await fireEvent.changeText(screen.getByLabelText('Central authenticator code'), '123456');
  await fireEvent.changeText(screen.getByLabelText('New Realm-local password'), 'first-realm-password');

  mockServerId = 'two';
  await screen.rerender(<ServerSettings />);
  await waitFor(() => expect(screen.getByText('Second Realm')).toBeTruthy());
  expect(screen.getByLabelText('Existing local account credential').props.value).toBe('');
  expect(screen.getByLabelText('Central authenticator code').props.value).toBe('');
  expect(screen.getByLabelText('New Realm-local password').props.value).toBe('');
});

test('a pending Central step-up cannot send the old credential after switching Realms', async () => {
  const pending = deferred();
  mockStepUpPost = jest.fn(() => pending.promise);
  const screen = await render(<ServerSettings />);
  await waitFor(() => expect(screen.getByLabelText('Existing local account credential')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('Central authenticator code'), '123456');
  await fireEvent.changeText(screen.getByLabelText('Existing local username'), 'old_user');
  await fireEvent.changeText(screen.getByLabelText('Existing local account credential'), 'first-realm-secret');
  fireEvent.press(screen.getByText('Claim local account'));
  await waitFor(() => expect(mockStepUpPost).toHaveBeenCalledTimes(1));

  mockServerId = 'two';
  await screen.rerender(<ServerSettings />);
  await act(async () => pending.resolve());
  expect(mockAssertion).not.toHaveBeenCalled();
  expect(mockClaimPost).not.toHaveBeenCalled();
});

test('phones open on the tab list, showing only Account Claim without admin permissions', async () => {
  mockSection = undefined;
  mockRealmUser = { id: 'central-user', role: 'member', permissionKeys: ['SEND_MESSAGES'] };
  const screen = await render(<ServerSettings />);
  await waitFor(() => expect(screen.queryByLabelText('Loading Realm permissions')).toBeNull());
  expect(screen.getByLabelText('Account Claim')).toBeTruthy();
  expect(screen.queryByLabelText('Members')).toBeNull();
  expect(screen.queryByLabelText('Existing local account credential')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Account Claim'));
  await waitFor(() => expect(screen.getByLabelText('Existing local account credential')).toBeTruthy());
});

test('admin tabs follow Realm permissions and open a placeholder', async () => {
  mockSection = undefined;
  mockRealmUser = { id: 'central-user', role: 'member', permissionKeys: ['MANAGE_ROLES', 'VIEW_AUDIT_LOG'] };
  const screen = await render(<ServerSettings />);
  await waitFor(() => expect(screen.getByLabelText('Members')).toBeTruthy());
  expect(screen.getByLabelText('Audit Log')).toBeTruthy();
  expect(screen.queryByLabelText('Webhooks')).toBeNull();
  expect(screen.queryByLabelText('Bots')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Theater YouTube'));
  await waitFor(() => expect(screen.getByLabelText('Theater YouTube is not available on mobile yet')).toBeTruthy());

  await fireEvent.press(screen.getByLabelText('Back'));
  await waitFor(() => expect(screen.getByLabelText('Members')).toBeTruthy());
  expect(mockBack).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

test('Realm owners see every tab, and viewing as a role hides the admin tabs', async () => {
  mockSection = undefined;
  mockRealmUser = { id: 'central-user', isOwner: true };
  const screen = await render(<ServerSettings />);
  await waitFor(() => expect(screen.getByLabelText('Template Import')).toBeTruthy());
  for (const label of ['Overview', 'Roles', 'Members', 'Moderation', 'Audit Log', 'Invites', 'Expressions',
    'Webhooks', 'Bots', 'Theater YouTube', 'Welcome Board']) {
    expect(screen.getByLabelText(label)).toBeTruthy();
  }
  await cleanup();

  mockRealmUser = { id: 'central-user', isOwner: true, viewAsRole: { roleId: 'r1', roleName: 'Member' } };
  const viewing = await render(<ServerSettings />);
  await waitFor(() => expect(viewing.queryByLabelText('Loading Realm permissions')).toBeNull());
  expect(viewing.getByLabelText('Account Claim')).toBeTruthy();
  expect(viewing.queryByLabelText('Overview')).toBeNull();
});
