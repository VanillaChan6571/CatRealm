import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockManifest = jest.fn();
const mockProposal = jest.fn();
const mockRegister = jest.fn(async (_options?: { force?: boolean }) => 'alice-device');
const mockPropose = jest.fn();
const mockAccept = jest.fn();
const mockPost = jest.fn();
const mockCanInitiateDMV3 = jest.fn(() => true);
const mockGetLocalDeviceId = jest.fn((): Promise<string> => Promise.resolve('alice-device'));
const mockGetSocket = jest.fn((): { on: jest.Mock; off: jest.Mock } | null => null);

jest.mock('@/components', () => {
  const { Text, Pressable } = require('react-native');
  return { Text, Pressable };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  accent: '#00aaff', bgElev1: '#111111', bgElev3: '#333333', text2: '#cccccc',
  textOnAccent: '#ffffff', lineSoft: '#555555', danger: '#ff0000',
} }) }));
jest.mock('@/lib/deviceIdentity', () => ({
  getLocalDeviceId: () => mockGetLocalDeviceId(),
  registerCurrentDevice: (options?: { force?: boolean }) => mockRegister(options),
}));
jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://auth.invalid', createAuthenticatedApi: () => ({ post: mockPost }) }));
jest.mock('@/lib/socket', () => ({ getSocket: () => mockGetSocket() }));
jest.mock('@/lib/dmV3Initiation', () => ({ canInitiateDMV3: () => mockCanInitiateDMV3() }));
jest.mock('@/stores/authStore', () => {
  const state = { user: { id: 'alice' } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
jest.mock('@/lib/dmKeyStore', () => ({
  fetchDMKeyManifest: (...args: unknown[]) => mockManifest(...args),
  fetchV3UpgradeProposal: (...args: unknown[]) => mockProposal(...args),
  proposeV3Upgrade: (...args: unknown[]) => mockPropose(...args),
  acceptV3Upgrade: (...args: unknown[]) => mockAccept(...args),
  cancelV3Upgrade: jest.fn(),
}));

import { DMV3UpgradeBanner } from '../DMV3UpgradeBanner';

const devices = [
  { id: 'alice-device', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'x', dmPqPublicKey: 'pq' },
  { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'x', dmPqPublicKey: 'pq' },
];
const v2Manifest = { conversationId: 'dm', activeSuite: 'v2', activeKeyVersion: 1,
  participantUserIds: ['alice', 'bob'], devices };
const overLimitDevices = [
  ...devices,
  ...Array.from({ length: 31 }, (_, index) => ({ ...devices[0], id: `alice-extra-${index}` })),
];

beforeEach(() => {
  mockCanInitiateDMV3.mockReset().mockReturnValue(true);
  mockRegister.mockReset().mockResolvedValue('alice-device');
  mockGetLocalDeviceId.mockReset().mockResolvedValue('alice-device');
  mockGetSocket.mockReset().mockReturnValue(null);
  mockPost.mockReset().mockResolvedValue({ data: { success: true } });
  mockManifest.mockReset();
  mockProposal.mockReset();
  mockPropose.mockReset();
  mockAccept.mockReset();
  mockProposal.mockResolvedValue(null);
});

test('an unflagged build hides V3 initiation while keeping device registration active', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'stable-v2' });
  const screen = await render(<DMV3UpgradeBanner conversationId="stable-v2"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(mockManifest).toHaveBeenCalled());
  await waitFor(() => expect(mockRegister).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
  expect(screen.queryByText('V3 encryption')).toBeNull();
});

test('an unflagged build keeps inline 2FA setup without offering a V3 upgrade', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);
  mockRegister.mockRejectedValueOnce({ response: { status: 403, data: { code: 'STEP_UP_REQUIRED' } } })
    .mockResolvedValue('alice-device');
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'stable-needs-key',
    devices: [{ ...devices[0], dmPqPublicKey: null }, devices[1]] });
  const screen = await render(<DMV3UpgradeBanner conversationId="stable-needs-key"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify and add V3 key' })).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
  fireEvent.changeText(screen.getByLabelText('2FA code to add V3 key'), '123456');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify and add V3 key' }).props.accessibilityState?.disabled).toBe(false));
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Verify and add V3 key' })); });
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/security/step-up', { totpCode: '123456' }));
});

test('an unflagged build cannot accept a pending peer upgrade in the banner', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'stable-offer' });
  mockProposal.mockResolvedValue({ proposalId: 'proposal', proposerUserId: 'bob', status: 'pending' });
  const screen = await render(<DMV3UpgradeBanner conversationId="stable-offer"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByText(/Update CatRealm to accept/)).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Accept V3 upgrade' })).toBeNull();
  expect(mockAccept).not.toHaveBeenCalled();
});

test('active V2 shows a dismissible V3 suggestion that retains history', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v2-suggestion' });
  const screen = await render(<DMV3UpgradeBanner conversationId="v2-suggestion" onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to V3' })).toBeTruthy());
  expect(screen.getByText('V2 encrypted DM')).toBeTruthy();
  expect(screen.getByText(/V2 history stays here/)).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull());
});

test('V2 upgrade allows ready devices while warning that other devices cannot decrypt', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v2-unready-device',
    devices: [...devices, { ...devices[0], id: 'alice-other', dmPqPublicKey: null }] });
  const screen = await render(<DMV3UpgradeBanner conversationId="v2-unready-device"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByText(/1 other trusted device will need a V3 key before it can decrypt new messages/)).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Upgrade to V3' })).toBeTruthy();
});

test.each([
  ['PQ', { dmPqPublicKey: null }],
  ['X25519', { dmPublicKey: null }],
])('a local device missing its %s key cannot propose through another ready device', async (keyName, missingKey) => {
  const conversationId = `local-not-ready-${keyName}`;
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId, devices: [
    { ...devices[0], ...missingKey }, { ...devices[0], id: 'alice-other' }, devices[1],
  ] });
  const screen = await render(<DMV3UpgradeBanner conversationId={conversationId}
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to V3' })).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Upgrade to V3' }).props.accessibilityState?.disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Retry V3 key registration' })).toBeTruthy();
  expect(mockPropose).not.toHaveBeenCalled();
});

test('a locally unready device cannot accept a peer V3 proposal', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'local-cannot-accept', devices: [
    { ...devices[0], dmPqPublicKey: null }, { ...devices[0], id: 'alice-other' }, devices[1],
  ] });
  mockProposal.mockResolvedValue({ proposalId: 'proposal', proposerUserId: 'bob', status: 'pending' });
  const screen = await render(<DMV3UpgradeBanner conversationId="local-cannot-accept"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByRole('button', { name: 'Accept V3 upgrade' })).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Accept V3 upgrade' }).props.accessibilityState?.disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Retry V3 key registration' })).toBeTruthy();
  expect(mockAccept).not.toHaveBeenCalled();
});

test('peer proposal shows the accept action even after a suggestion was dismissed', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v2-offer' });
  mockProposal.mockResolvedValue({ proposalId: 'proposal', proposerUserId: 'bob', status: 'pending' });
  const screen = await render(<DMV3UpgradeBanner conversationId="v2-offer" onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Accept V3 upgrade' })).toBeTruthy());
  expect(screen.getByText('V2 DM · V3 upgrade pending')).toBeTruthy();
  expect(screen.getByText(/V2 history will stay readable/)).toBeTruthy();
});

test('a proposed upgrade keeps the current V2 state explicit until the peer accepts', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v2-awaiting-peer' });
  mockProposal.mockResolvedValue({ proposalId: 'proposal', proposerUserId: 'alice', status: 'pending' });
  const screen = await render(<DMV3UpgradeBanner conversationId="v2-awaiting-peer"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByText('V2 DM · V3 upgrade pending')).toBeTruthy());
  expect(screen.getByText(/V2 messages continue until the other person accepts/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
});

test('a delayed V2 refresh cannot replace a newer committed V3 view', async () => {
  let resolveFirstDevice!: (deviceId: string) => void;
  const firstDevice = new Promise<string>((resolve) => { resolveFirstDevice = resolve; });
  mockGetLocalDeviceId.mockImplementationOnce(() => firstDevice).mockResolvedValue('alice-device');
  mockManifest.mockResolvedValueOnce({ ...v2Manifest, conversationId: 'upgrade-race' })
    .mockResolvedValue({ ...v2Manifest, conversationId: 'upgrade-race', activeSuite: 'v3',
      activeKeyVersion: 2, devices: [{ ...devices[0], dmPqPublicKey: null }, devices[1]] });
  const socket = { on: jest.fn(), off: jest.fn() };
  mockGetSocket.mockReturnValue(socket);
  const screen = await render(<DMV3UpgradeBanner conversationId="upgrade-race"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(mockGetLocalDeviceId).toHaveBeenCalledTimes(1));
  const onUpgrade: ((payload: { conversationId: string }) => void) | undefined =
    socket.on.mock.calls.find(([event]) => event === 'dm:v3-upgrade:updated')?.[1];
  expect(onUpgrade).toBeDefined();
  await act(async () => { onUpgrade?.({ conversationId: 'upgrade-race' }); });
  await waitFor(() => expect(screen.getByText('Set up V3 on this device')).toBeTruthy());

  await act(async () => { resolveFirstDevice('alice-device'); });
  expect(screen.getByText('Set up V3 on this device')).toBeTruthy();
  expect(screen.queryByText('V2 encrypted DM')).toBeNull();
});

test('a failed proposal refresh does not hide a pending V3 upgrade', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'pending-refresh' });
  mockProposal.mockResolvedValueOnce({ proposalId: 'proposal', proposerUserId: 'alice', status: 'pending' })
    .mockRejectedValueOnce(new Error('Temporary network failure'));
  const socket = { on: jest.fn(), off: jest.fn() };
  mockGetSocket.mockReturnValue(socket);
  const screen = await render(<DMV3UpgradeBanner conversationId="pending-refresh"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByText('V2 DM · V3 upgrade pending')).toBeTruthy());
  const onUpgrade: ((payload: { conversationId: string }) => void) | undefined =
    socket.on.mock.calls.find(([event]) => event === 'dm:v3-upgrade:updated')?.[1];
  await act(async () => { onUpgrade?.({ conversationId: 'pending-refresh' }); });
  await waitFor(() => expect(mockProposal).toHaveBeenCalledTimes(2));
  expect(screen.getByText('V2 DM · V3 upgrade pending')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
});

test('committed V3 hides the upgrade suggestion', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v3-dm', activeSuite: 'v3', activeKeyVersion: 2 });
  const screen = await render(<DMV3UpgradeBanner conversationId="v3-dm" onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(mockManifest).toHaveBeenCalled());
  expect(screen.queryByText('V3 encryption')).toBeNull();
});

test('an older trusted device sees how to register its V3 key before decrypting', async () => {
  mockRegister.mockRejectedValueOnce({ response: { status: 403, data: { code: 'STEP_UP_REQUIRED' } } });
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'v3-needs-key', activeSuite: 'v3',
    activeKeyVersion: 2, devices: [{ ...devices[0], dmPqPublicKey: null }, devices[1]] });
  const screen = await render(<DMV3UpgradeBanner conversationId="v3-needs-key"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByText(/This device needs a V3 key before it can decrypt new messages/)).toBeTruthy());
  expect(screen.getByText('Set up V3 on this device')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Verify and add V3 key' })).toBeTruthy();
});

test('a new DM waits for V3-capable devices', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'new-dm', activeSuite: null, activeKeyVersion: null,
    devices: [devices[0], { ...devices[1], dmPqPublicKey: null }] });
  const screen = await render(<DMV3UpgradeBanner conversationId="new-dm" onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByText(/New DMs use V3 hybrid encryption/)).toBeTruthy());
  expect(screen.getByText('Prepare V3 DM')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
});

test('a new DM still prompts this device when another device on the account is V3-ready', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'new-dm-local-v2', activeSuite: null,
    activeKeyVersion: null, devices: [{ ...devices[0], dmPqPublicKey: null },
      { ...devices[0], id: 'alice-other' }, devices[1]] });
  const screen = await render(<DMV3UpgradeBanner conversationId="new-dm-local-v2"
    onChanged={jest.fn()} onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByText(/Add a V3 key to this device/)).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Retry V3 key registration' })).toBeTruthy();
});

test('a trusted Mobile device adds its V3 key after in-place 2FA without signing out', async () => {
  let pqRegistered = false;
  mockRegister.mockRejectedValueOnce({ response: { status: 403, data: {
    code: 'STEP_UP_REQUIRED', error: 'Verify your existing authenticator before managing account security.',
  } } }).mockImplementationOnce(async () => {
    pqRegistered = true;
    return 'alice-device';
  });
  mockManifest.mockImplementation(async () => ({
    ...v2Manifest,
    conversationId: 'needs-own-pq',
    devices: [{ ...devices[0], dmPqPublicKey: pqRegistered ? 'pq' : null }, devices[1]],
  }));
  const onChanged = jest.fn();
  const screen = await render(<DMV3UpgradeBanner conversationId="needs-own-pq"
    onChanged={onChanged} onOpenAccountSecurity={jest.fn()} />);

  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify and add V3 key' })).toBeTruthy());
  expect(screen.queryByText(/fresh sign-in/i)).toBeNull();
  fireEvent.changeText(screen.getByLabelText('2FA code to add V3 key'), '123456');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify and add V3 key' }).props.accessibilityState?.disabled).toBe(false));
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Verify and add V3 key' })); });

  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/security/step-up', { totpCode: '123456' }));
  await waitFor(() => expect(mockRegister).toHaveBeenLastCalledWith({ force: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Upgrade to V3' })).toBeTruthy());
  expect(onChanged).toHaveBeenCalled();
});

test('too many trusted devices blocks proposing V3 and opens device management', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'over-limit', devices: overLimitDevices });
  const onOpenAccountSecurity = jest.fn();
  const screen = await render(<DMV3UpgradeBanner conversationId="over-limit" onChanged={jest.fn()}
    onOpenAccountSecurity={onOpenAccountSecurity} />);
  await waitFor(() => expect(screen.getByText(/this DM has 33 V3-ready devices/i)).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Upgrade to V3' }).props.accessibilityState?.disabled).toBe(true);
  fireEvent.press(screen.getByRole('button', { name: 'Manage devices' }));
  expect(onOpenAccountSecurity).toHaveBeenCalledTimes(1);
  expect(mockPropose).not.toHaveBeenCalled();
});

test('too many trusted devices blocks accepting a pending V3 upgrade', async () => {
  mockManifest.mockResolvedValue({ ...v2Manifest, conversationId: 'over-limit-offer', devices: overLimitDevices });
  mockProposal.mockResolvedValue({ proposalId: 'proposal', proposerUserId: 'bob', status: 'pending' });
  const screen = await render(<DMV3UpgradeBanner conversationId="over-limit-offer" onChanged={jest.fn()}
    onOpenAccountSecurity={jest.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Accept V3 upgrade' })).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Accept V3 upgrade' }).props.accessibilityState?.disabled).toBe(true);
  expect(mockAccept).not.toHaveBeenCalled();
});
