import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ModerationSection, parseBannedWords } from '../realmSettings/ModerationSection';
import { AuditLogSection, auditDetailRows, formatAuditAction } from '../realmSettings/AuditLogSection';

let mockSettings: Record<string, unknown> = {};
let mockAuditPages: Record<string, unknown>[] = [];
const mockGet = jest.fn(async (path: string) => {
  if (path === '/api/moderation/settings') return { data: mockSettings };
  if (path === '/api/moderation/audit-log/retention') return { data: { retention_days: 90 } };
  if (path.startsWith('/api/moderation/audit-log?')) return { data: mockAuditPages.shift() ?? { logs: [], total: 0, cursor: null } };
  return { data: null };
});
const mockPut = jest.fn(async () => ({ data: { success: true } }));
const mockCreateApi = jest.fn((_url?: string, _token?: string) => ({ get: mockGet, put: mockPut }));
const mockServers = [{ id: 'one', name: 'First Realm', url: 'https://one.invalid', token: 'token-one' }];
const mockServerState = {
  servers: mockServers,
  refreshCentralRealmToken: jest.fn(async () => null),
  byId: (id: string) => mockServers.find((server) => server.id === id),
};
const mockAuthState = { user: { id: 'central-user', accountType: 'central' }, token: 'central-token' };

jest.mock('lucide-react-native', () => ({
  Bot: 'Icon', Hash: 'Icon', Link: 'Icon', MessageSquare: 'Icon', RefreshCw: 'Icon', Settings: 'Icon',
  Shield: 'Icon', SmilePlus: 'Icon', UserRound: 'Icon', Webhook: 'Icon',
}));
jest.mock('@/components', () => {
  const RN = require('react-native');
  return { Text: RN.Text, Pressable: RN.Pressable };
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

beforeEach(() => {
  jest.clearAllMocks();
  mockSettings = { banned_words: ['spam', 'scam'], default_slowmode: 5, timeout_defaults: { minutes: 10 } };
  mockAuditPages = [];
});

test('banned words split on commas and drop blanks', () => {
  expect(parseBannedWords(' spam, ,scam ,, eggs ')).toEqual(['spam', 'scam', 'eggs']);
});

test('moderation loads, validates slowmode and saves with the Realm token', async () => {
  const screen = await render(<ModerationSection serverId="one" />);
  await waitFor(() => expect(screen.getByLabelText('Banned words').props.value).toBe('spam, scam'));
  expect(mockCreateApi).toHaveBeenCalledWith('https://one.invalid', 'token-one');
  expect(screen.getByLabelText('Default slowmode in seconds').props.value).toBe('5');

  await fireEvent.changeText(screen.getByLabelText('Default slowmode in seconds'), '4000');
  expect(screen.getByText('Use a whole number from 0 to 3600.')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Save moderation settings'));
  expect(mockPut).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Default slowmode in seconds'), '30');
  await fireEvent.changeText(screen.getByLabelText('Banned words'), 'spam, eggs');
  await fireEvent.press(screen.getByLabelText('Save moderation settings'));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/api/moderation/settings', {
    banned_words: ['spam', 'eggs'], default_slowmode: 30, timeout_defaults: { minutes: 10 },
  }));
  await waitFor(() => expect(screen.getByText('Moderation settings saved.')).toBeTruthy());
});

test('audit entries show actor, target and details, filter by kind and load more', async () => {
  mockAuditPages = [
    { logs: [{ id: 'a1', action_type: 'MEMBER_KICK', moderator_id: 'u1', target_id: 'u2', target_type: 'user',
      channel_id: null, details: { reason: 'spam' }, created_at: 1_700_000_000 }],
      users: { u1: { username: 'vanilla', display_name: 'Vanilla', avatar: null }, u2: { username: 'mochi', display_name: null, avatar: null } },
      total: 2, cursor: 'c1' },
    { logs: [{ id: 'a2', action_type: 'ROLE_UPDATE', moderator_id: null, target_id: 'r1', target_type: 'role',
      channel_id: null, details: { changes: { name: { before: 'Mod', after: 'Moderator' } } }, created_at: 1_700_000_100 }],
      users: {}, total: 2, cursor: null },
    { logs: [], users: {}, total: 0, cursor: null },
  ];
  const screen = await render(<AuditLogSection serverId="one" realmUser={{ role: 'member', permissionKeys: ['VIEW_AUDIT_LOG'] }} />);
  await waitFor(() => expect(screen.getByText('Member Kick')).toBeTruthy());
  expect(screen.getByText('Vanilla → mochi')).toBeTruthy();
  expect(screen.getByText('2 entries')).toBeTruthy();
  // Only the owner sees retention.
  expect(screen.queryByLabelText('Keep audit log entries for 30 days')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Load more entries'));
  await waitFor(() => expect(screen.getByText('Role Update')).toBeTruthy());
  expect(mockGet).toHaveBeenLastCalledWith('/api/moderation/audit-log?limit=50&cursor=c1');
  expect(screen.getByText('System → role r1')).toBeTruthy();
  expect(screen.queryByLabelText('Load more entries')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Show invites entries'));
  await waitFor(() => expect(screen.getByText('No audit log entries match.')).toBeTruthy());
  expect(mockGet).toHaveBeenLastCalledWith('/api/moderation/audit-log?limit=50&action_types=INVITE_CREATE%2CINVITE_DELETE');
});

test('the owner can change how long the audit log is kept', async () => {
  const screen = await render(<AuditLogSection serverId="one" realmUser={{ isOwner: true }} />);
  await waitFor(() => expect(screen.getByLabelText('Keep audit log entries for 90 days')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('Keep audit log entries for forever'));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/api/moderation/audit-log/retention', { retention_days: null }));
});

test('audit helpers format actions and change rows like desktop', () => {
  expect(formatAuditAction('MEMBER_ROLES_UPDATE')).toBe('Member Roles Update');
  expect(formatAuditAction('theater_youtube_cookies_cleared')).toBe('Theater Youtube Cookies Cleared');
  expect(auditDetailRows({ username: 'mochi', before: 1, after: 2 })).toEqual([
    { label: 'Username', value: 'mochi' },
    { label: 'Change', value: '1 → 2' },
  ]);
  expect(auditDetailRows(null)).toEqual([]);
});
