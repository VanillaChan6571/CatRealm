import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ExpressionsSection } from '../realmSettings/ExpressionsSection';

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockRefresh = jest.fn();
const mockGetRealmApi = jest.fn(async () => ({
  api: { get: mockGet, patch: mockPatch },
  serverUrl: 'https://realm.example.test',
  isCurrent: () => true,
}));

jest.mock('lucide-react-native', () => ({ Check: 'Icon', Pencil: 'Icon', X: 'Icon' }));
jest.mock('@/components', () => {
  const RN = require('react-native');
  return { Text: RN.Text, Pressable: RN.Pressable };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  accent: '#659', bgElev1: '#222', bgElev2: '#333', text: '#fff', text2: '#ddd',
  text3: '#aaa', textOnAccent: '#fff', danger: '#f00', lineSoft: '#444',
} }) }));
jest.mock('@/lib/expressionCache', () => ({ refreshExpressions: (url: string) => mockRefresh(url) }));
jest.mock('../realmSettings/useRealmApi', () => ({
  useRealmApi: () => mockGetRealmApi,
  realmErrorMessage: (error: { response?: { data?: { error?: string } } }, fallback: string) =>
    error.response?.data?.error ?? fallback,
}));

const emote = { id: 'emote-1', name: 'old_cat', type: 'emotes', absolute_url: 'https://realm.example.test/cat.png' };
const sticker = { id: 'sticker-1', name: 'wave', type: 'anim-stickers', absolute_url: 'https://realm.example.test/wave.gif' };

beforeEach(() => {
  jest.clearAllMocks();
  mockGet.mockResolvedValue({ data: [emote, sticker] });
  mockPatch.mockResolvedValue({ data: { ...emote, name: 'new-cat' } });
});

test('an emote manager can rename an emote while sticker actions stay hidden', async () => {
  const screen = await render(<ExpressionsSection serverId="realm-1"
    realmUser={{ role: 'member', permissionKeys: ['MANAGE_CUSTOM_EMOTES'] }} />);
  await waitFor(() => expect(screen.getByText(':old_cat:')).toBeTruthy());
  expect(screen.getByLabelText('Rename old_cat')).toBeTruthy();
  expect(screen.queryByLabelText('Rename wave')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Rename old_cat'));
  await fireEvent.changeText(screen.getByLabelText('New name for old_cat'), 'New Cat');
  await fireEvent.press(screen.getByLabelText('Save rename old_cat'));

  await waitFor(() => expect(mockPatch).toHaveBeenCalledWith(
    '/api/expressions/emote-1', { name: 'New Cat' },
  ));
  await waitFor(() => expect(screen.getByText(':new-cat:')).toBeTruthy());
  expect(mockRefresh).toHaveBeenCalledWith('https://realm.example.test');
});

test('a sticker manager sees sticker rename, and a conflict keeps the editor open', async () => {
  mockPatch.mockRejectedValue({ response: { data: { error: 'That name is already in use.' } } });
  const screen = await render(<ExpressionsSection serverId="realm-1"
    realmUser={{ role: 'member', permissionKeys: ['MANAGE_CUSTOM_STICKERS'] }} />);
  await waitFor(() => expect(screen.getByText(':wave:')).toBeTruthy());
  expect(screen.queryByLabelText('Rename old_cat')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Rename wave'));
  await fireEvent.changeText(screen.getByLabelText('New name for wave'), 'new_wave');
  await fireEvent.press(screen.getByLabelText('Save rename wave'));

  await waitFor(() => expect(screen.getByText('That name is already in use.')).toBeTruthy());
  expect(screen.getByLabelText('New name for wave').props.value).toBe('new_wave');
  expect(mockRefresh).not.toHaveBeenCalled();
});
