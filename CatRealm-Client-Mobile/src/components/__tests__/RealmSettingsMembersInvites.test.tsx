import { Alert, Share } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { MembersSection } from '../realmSettings/MembersSection';
import { InvitesSection, inviteExpiryLabel } from '../realmSettings/InvitesSection';

let mockMembers: unknown[] = [];
let mockInvites: unknown[] = [];
const mockRoles = [
  { id: 'everyone', name: 'Everyone', color: null, is_default: 1 },
  { id: 'mod', name: 'Moderator', color: '#3a7', is_default: 0 },
];
const mockGet = jest.fn(async (path: string) => ({
  data: path === '/api/admin/users' ? mockMembers
    : path === '/api/admin/roles' ? mockRoles
    : path === '/api/invites' ? mockInvites : null,
}));
const mockPut = jest.fn(async () => ({ data: { success: true } }));
const mockPost = jest.fn(async () => ({ data: { success: true } }));
const mockDelete = jest.fn(async () => ({ data: { success: true } }));
const mockCreateApi = jest.fn((_url?: string, _token?: string) => ({ get: mockGet, put: mockPut, post: mockPost, delete: mockDelete }));
const mockServers = [{ id: 'one', name: 'First Realm', url: 'https://one.invalid', token: 'token-one' }];
const mockServerState = {
  servers: mockServers,
  refreshCentralRealmToken: jest.fn(async () => null),
  byId: (id: string) => mockServers.find((server) => server.id === id),
};
const mockAuthState = { user: { id: 'central-user', accountType: 'central' }, token: 'central-token' };

jest.mock('lucide-react-native', () => ({
  Ban: 'Icon', ChevronDown: 'Icon', ChevronUp: 'Icon', Search: 'Icon', UserX: 'Icon',
  Link: 'Icon', Plus: 'Icon', Share2: 'Icon', Trash2: 'Icon',
}));
jest.mock('@/components', () => {
  const RN = require('react-native');
  return {
    Text: RN.Text,
    Pressable: RN.Pressable,
    Avatar: ({ username }: { username: string }) => require('react').createElement(RN.Text, null, `avatar:${username}`),
    CreateInviteModal: ({ visible, serverUrl, token }: { visible: boolean; serverUrl?: string; token?: string }) =>
      visible ? require('react').createElement(RN.Text, null, `create-invite:${serverUrl}:${token}`) : null,
  };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  bgApp: '#111', bgElev1: '#222', bgElev2: '#333', text: '#fff', text2: '#ddd', text3: '#aaa',
  textOnAccent: '#fff', accent: '#659', online: '#0f0', danger: '#f00', lineSoft: '#444',
} }) }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({ ...mockAuthState, isCurrent: () => true }) }));
jest.mock('@/lib/api', () => ({ createApi: (url?: string, token?: string) => mockCreateApi(url, token) }));
jest.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: unknown) => unknown) => selector(mockAuthState), {
    getState: () => mockAuthState,
  }),
}));
jest.mock('@/stores/serverStore', () => ({
  useServerStore: Object.assign((selector: (state: unknown) => unknown) => selector(mockServerState), {
    getState: () => mockServerState,
  }),
}));

const manager = { id: 'central-user', role: 'member', permissionKeys: ['MANAGE_ROLES', 'KICK_MEMBER', 'CREATE_INVITE'] };

beforeEach(() => {
  jest.clearAllMocks();
  mockMembers = [
    { id: 'owner', username: 'Vanilla', avatar: null, role: 'owner', roleIds: ['everyone'], isOwner: true },
    { id: 'u2', username: 'Mochi', avatar: null, role: 'member', roleIds: ['everyone'], isOwner: false },
  ];
  mockInvites = [
    { code: 'abc123', channel_id: null, channel_name: null, creator_username: 'Vanilla',
      max_uses: 0, current_uses: 2, expires_at: null, created_at: 1 },
  ];
});

test('members load with the Realm token, and roles toggle and kick only where allowed', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await render(<MembersSection serverId="one" realmUser={manager} />);
  await waitFor(() => expect(screen.getByText('Mochi')).toBeTruthy());
  expect(mockCreateApi).toHaveBeenCalledWith('https://one.invalid', 'token-one');
  expect(screen.getByText('2 members')).toBeTruthy();

  await fireEvent.changeText(screen.getByLabelText('Search members'), 'moc');
  expect(screen.queryByText('Vanilla')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Search members'), '');

  // The owner can't be kicked or banned.
  await fireEvent.press(screen.getByLabelText('Vanilla, show actions'));
  expect(screen.queryByLabelText('Kick Vanilla')).toBeNull();
  // Only the owner may change the owner's roles.
  expect(screen.getByLabelText('Moderator role')).toBeDisabled();
  await fireEvent.press(screen.getByLabelText('Vanilla, hide actions'));

  await fireEvent.press(screen.getByLabelText('Mochi, show actions'));
  expect(screen.getByLabelText('Kick Mochi')).toBeTruthy();
  expect(screen.queryByLabelText('Ban Mochi')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Moderator role'));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/api/admin/users/u2/roles', { roleIds: ['everyone', 'mod'] }));
  await waitFor(() => expect(screen.queryByLabelText('Saving Mochi')).toBeNull());

  await fireEvent.press(screen.getByLabelText('Kick Mochi'));
  expect(alert).toHaveBeenCalledWith('Kick Mochi?', expect.any(String), expect.any(Array));
  expect(mockPost).not.toHaveBeenCalled();
  const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
  buttons.find((button) => button.text === 'Kick')?.onPress?.();
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/admin/users/u2/kick', { reason: '' }));
  alert.mockRestore();
});

test('invites list, share, revoke after a confirm, and open create on this Realm', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  const screen = await render(<InvitesSection serverId="one" realmUser={manager} />);
  await waitFor(() => expect(screen.getByText('abc123')).toBeTruthy());
  expect(screen.getByText('2 uses, no limit · Never expires')).toBeTruthy();

  await fireEvent.press(screen.getByLabelText('Share invite abc123'));
  expect(share).toHaveBeenCalledWith({ message: 'https://catrealm.app/invite/abc123' });

  await fireEvent.press(screen.getByLabelText('Revoke invite abc123'));
  expect(mockDelete).not.toHaveBeenCalled();
  const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
  buttons.find((button) => button.text === 'Revoke')?.onPress?.();
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('/api/invites/abc123'));
  await waitFor(() => expect(screen.queryByText('abc123')).toBeNull());

  await fireEvent.press(screen.getByLabelText('Create invite'));
  await waitFor(() => expect(screen.getByText('create-invite:https://one.invalid:token-one')).toBeTruthy());
  alert.mockRestore();
  share.mockRestore();
});

test('create invite is hidden without the permission', async () => {
  const screen = await render(<InvitesSection serverId="one" realmUser={{ role: 'member', permissionKeys: ['MANAGE_ROLES'] }} />);
  await waitFor(() => expect(screen.getByText('abc123')).toBeTruthy());
  expect(screen.queryByLabelText('Create invite')).toBeNull();
});

test('invite expiry labels', () => {
  expect(inviteExpiryLabel(null, 1000)).toBe('Never expires');
  expect(inviteExpiryLabel(500, 1000)).toBe('Expired');
  expect(inviteExpiryLabel(1000 + 3 * 86400, 1000)).toBe('Expires in 3d');
  expect(inviteExpiryLabel(1000 + 5 * 3600, 1000)).toBe('Expires in 5h');
  expect(inviteExpiryLabel(1000 + 60, 1000)).toBe('Expires in under 1h');
});
