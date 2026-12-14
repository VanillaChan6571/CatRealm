import { Alert } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { OverviewSection, overviewFormError, ownerLimitFields } from '../realmSettings/OverviewSection';

let mockSettings: Record<string, unknown> = {};
const mockGet = jest.fn(async (path: string) => {
  if (path === '/api/admin/settings') return { data: mockSettings };
  if (path === '/api/server') return { data: { version: '2.4.0', gitHash: 'abc1234', buildInfo: '2.4.0 (abc1234)' } };
  return { data: null };
});
const mockPut = jest.fn(async (_path: string, body: Record<string, unknown>) => ({ data: { ...mockSettings, ...body } }));
const mockPost = jest.fn(async (path: string) => ({ data: path.endsWith('server-icon')
  ? { serverIcon: '/ugc/server/RealmIcon.png?v=2' } : { serverBanner: '/ugc/server/RealmBanner.png?v=2' } }));
const mockDelete = jest.fn(async () => ({ data: { success: true } }));
const mockCreateApi = jest.fn((_url?: string, _token?: string) => ({ get: mockGet, put: mockPut, post: mockPost, delete: mockDelete }));
const mockPickImage = jest.fn();
const mockServers = [{ id: 'one', name: 'First Realm', url: 'https://one.invalid', token: 'token-one' }];
const mockServerState = {
  servers: mockServers,
  refreshCentralRealmToken: jest.fn(async () => null),
  byId: (id: string) => mockServers.find((server) => server.id === id),
};
const mockAuthState = { user: { id: 'central-user', accountType: 'central' }, token: 'central-token' };

jest.mock('lucide-react-native', () => ({ Info: 'Icon' }));
jest.mock('@/components', () => {
  const RN = require('react-native');
  return { Text: RN.Text, Pressable: RN.Pressable };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  bgApp: '#111', bgElev1: '#222', bgElev2: '#333', text: '#fff', text2: '#ddd', text3: '#aaa',
  textOnAccent: '#fff', accent: '#659', online: '#0f0', danger: '#f00', lineSoft: '#444',
} }) }));
jest.mock('@/lib/pickImage', () => ({ pickImage: (name: string) => mockPickImage(name) }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({ ...mockAuthState, isCurrent: () => true }) }));
jest.mock('@/lib/api', () => ({
  AUTH_BASE: 'https://central.invalid',
  createApi: (url?: string, token?: string) => mockCreateApi(url, token),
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
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSettings = {
    name: 'Cat Cafe', description: 'Cozy', registrationOpen: true, mentionAlias: '@everyone',
    serverIcon: '/ugc/server/RealmIcon.png?v=1', serverBanner: null,
    mediaMaxMb: 50, mediaRemoveLimits: false, theaterUploadMaxMb: 2048, theaterUploadHardMaxMb: 10240,
    maxPins: 300, avatarMaxMb: 10, maxEmotes: 100, maxAnimatedEmotes: 50, maxStickers: 100, maxAnimatedStickers: 50,
  };
});

test('form checks follow the server limits', () => {
  const fields = ownerLimitFields({ mediaRemoveLimits: false, theaterUploadHardMaxMb: 4096 });
  const form = { name: 'Cat Cafe', description: '', mentionAlias: '@all', limits: {} };
  expect(overviewFormError(form, fields)).toBeNull();
  expect(overviewFormError({ ...form, name: ' a ' }, fields)).toBe('The Realm name must be 2 to 50 characters.');
  expect(overviewFormError({ ...form, mentionAlias: '@' }, fields)).toBe('The mention alias must be 2 to 20 characters.');
  expect(overviewFormError({ ...form, limits: { maxPins: '20' } }, fields))
    .toBe('Pinned messages per channel: Use a whole number from 50 to 1000.');
  expect(overviewFormError({ ...form, limits: { theaterUploadMaxMb: '5000' } }, fields))
    .toBe('Theater upload limit (MB): Use a whole number from 1 to 4096.');
  const unlimited = ownerLimitFields({ mediaRemoveLimits: true, theaterUploadHardMaxMb: 4096 });
  expect(overviewFormError({ ...form, limits: { mediaMaxMb: '5000' } }, unlimited)).toBeNull();
});

test('a manager edits the basics and never sends the owner limits', async () => {
  const screen = await render(<OverviewSection serverId="one" realmUser={{ role: 'member', permissionKeys: ['MANAGE_SERVER'] }} />);
  await waitFor(() => expect(screen.getByLabelText('Realm name').props.value).toBe('Cat Cafe'));
  expect(mockCreateApi).toHaveBeenCalledWith('https://one.invalid', 'token-one');
  await waitFor(() => expect(screen.getByText('Build 2.4.0 (abc1234)')).toBeTruthy());
  expect(screen.getByLabelText('Current realm icon').props.source).toEqual({ uri: 'https://one.invalid/ugc/server/RealmIcon.png?v=1' });
  expect(screen.queryByLabelText('Pinned messages per channel')).toBeNull();

  await fireEvent.changeText(screen.getByLabelText('Realm name'), 'C');
  expect(screen.getByText('The Realm name must be 2 to 50 characters.')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Save Realm settings'));
  expect(mockPut).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Realm name'), 'Cat Lounge ');
  await fireEvent(screen.getByLabelText('Allow new registrations'), 'valueChange', false);
  await fireEvent.press(screen.getByLabelText('Save Realm settings'));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/api/admin/settings', {
    name: 'Cat Lounge', description: 'Cozy', registrationOpen: false, mentionAlias: '@everyone',
  }));
  await waitFor(() => expect(screen.getByText('Realm settings saved.')).toBeTruthy());
});

test('the owner also saves the limits', async () => {
  const screen = await render(<OverviewSection serverId="one" realmUser={{ isOwner: true }} />);
  await waitFor(() => expect(screen.getByLabelText('Pinned messages per channel').props.value).toBe('300'));
  await fireEvent.changeText(screen.getByLabelText('Pinned messages per channel'), '20');
  expect(screen.getByText('Pinned messages per channel: Use a whole number from 50 to 1000.')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Pinned messages per channel'), '500');
  await fireEvent.press(screen.getByLabelText('Save Realm settings'));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/api/admin/settings', expect.objectContaining({
    name: 'Cat Cafe', maxPins: 500, mediaMaxMb: 50, theaterUploadMaxMb: 2048, maxAnimatedStickers: 50,
  })));
});

test('icon and banner upload, refuse other image types and remove after a confirm', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await render(<OverviewSection serverId="one" realmUser={{ isOwner: true }} />);
  await waitFor(() => expect(screen.getByLabelText('Upload realm banner')).toBeTruthy());

  mockPickImage.mockResolvedValueOnce({ uri: 'file:///banner.webp', mimeType: 'image/webp', name: 'banner.webp' });
  await fireEvent.press(screen.getByLabelText('Upload realm banner'));
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Use a PNG, JPG or GIF image', expect.any(String)));
  expect(mockPost).not.toHaveBeenCalled();

  mockPickImage.mockResolvedValueOnce({ uri: 'file:///banner.png', mimeType: 'image/png', name: 'banner.png' });
  await fireEvent.press(screen.getByLabelText('Upload realm banner'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/admin/server-banner', expect.anything(),
    { headers: { 'Content-Type': 'multipart/form-data' } }));
  await waitFor(() => expect(screen.getByLabelText('Current realm banner').props.source)
    .toEqual({ uri: 'https://one.invalid/ugc/server/RealmBanner.png?v=2' }));

  await fireEvent.press(screen.getByLabelText('Remove realm icon'));
  const lastAlert = alert.mock.calls[alert.mock.calls.length - 1];
  expect(lastAlert?.[0]).toBe('Remove the Realm icon?');
  const buttons = lastAlert?.[2] as { text: string; onPress?: () => void }[];
  buttons.find((button) => button.text === 'Remove')?.onPress?.();
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('/api/admin/server-icon'));
  await waitFor(() => expect(screen.queryByLabelText('Current realm icon')).toBeNull());
  alert.mockRestore();
});
