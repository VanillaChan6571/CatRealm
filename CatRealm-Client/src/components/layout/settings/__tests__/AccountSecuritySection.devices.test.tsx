import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), logout: vi.fn(), audit: vi.fn(), reviewLegacy: vi.fn(), legacy: 0 }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../../lib/authApi', () => ({ AUTH_BASE: 'https://auth.example', createAuthenticatedApi: () => ({ get: mock.get, post: mock.post }) }));
vi.mock('../../../../lib/deviceIdentity', () => ({ getLocalDeviceId: () => 'current-device', clearLocalDeviceIdentity: vi.fn() }));
vi.mock('../../../../stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: { logout: typeof mock.logout; user: { id: string } }) => unknown) =>
    selector({ logout: mock.logout, user: { id: 'alice' } }), { getState: () => ({ user: { id: 'alice' } }) }),
}));
vi.mock('../../../../stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: { autoTryHttpRealmGateway: boolean; setAutoTryHttpRealmGateway: () => void }) => unknown) =>
    selector({ autoTryHttpRealmGateway: false, setAutoTryHttpRealmGateway: vi.fn() }),
}));
vi.mock('../../../../lib/httpRealmGateway', () => ({ httpRealmGatewayEnabled: () => false }));
vi.mock('../../../../lib/dmKeyVault', () => ({ forgetDMVault: vi.fn(), auditCurrentDMVault: mock.audit, reviewLegacyDMConversations: mock.reviewLegacy, getLegacyDMKeyDiagnostics: () => ({ entries: mock.legacy }) }));
vi.mock('../../../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null }));

import { AccountSecuritySection } from '../AccountSecuritySection';

const device = (id: string, deviceName: string, revokedAt: number | null = null) => ({
  id, deviceName, platform: 'desktop', browserName: null,
  dmTrustState: revokedAt ? 'revoked' : 'trusted', deviceSecurity: 'software_protected',
  boundWebAuthnCredentialId: null, lastProofAt: null, proofRequiredOnLaunch: false,
  trustedAt: 1, trustedByDeviceId: null, pushCapable: false,
  firstSeenAt: 1, lastSeenAt: 1, revokedAt,
});

beforeEach(() => {
  vi.clearAllMocks();
  mock.legacy = 0;
  mock.get.mockImplementation((path: string) => {
    if (path === '/api/devices') return Promise.resolve({ data: { devices: [
      device('old-device', 'Old laptop'), device('current-device', 'Current laptop'),
      ...Array.from({ length: 12 }, (_, index) => device(`other-${index}`, `Other ${index}`)),
    ] } });
    if (path === '/api/security/webauthn/credentials') return Promise.resolve({ data: { credentials: [] } });
    if (path === '/api/security/backup-codes/status') return Promise.resolve({ data: { generated: false } });
    return Promise.reject(new Error(`Unexpected GET ${path}`));
  });
  mock.post.mockResolvedValue({ data: { success: true } });
});

it('distinguishes a clean encrypted-vault audit from old plaintext copies', async () => {
  mock.legacy = 6;
  mock.audit.mockResolvedValue({ records: 4, accessible: 4, needsReview: 0, couldNotCheck: 0 });
  mock.reviewLegacy.mockResolvedValue({ entries: 6, matches: [{ username: 'friend', entries: 4 }], unidentified: 2 });
  render(<AccountSecuritySection />);
  expect(screen.getByText(/Old plaintext key copies on this installation: 6/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show matching old DM usernames' }));
  expect(await screen.findByText('@friend: 4 old key entries')).toBeTruthy();
  expect(screen.getByText('2 entries could not be matched to a DM in this account.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Check encrypted keys' }));
  expect(await screen.findByText(/Encrypted records needing review: 0/)).toBeTruthy();
  expect(screen.getByText(/These are separate from the encrypted records checked below/)).toBeTruthy();
});
afterEach(cleanup);

it('opens removal beside the selected device and hides it after successful revocation', async () => {
  render(<AccountSecuritySection />);
  const oldName = await screen.findByText('Old laptop');
  const oldCard = oldName.closest('.rounded') as HTMLElement;
  expect(oldCard).toBeTruthy();
  fireEvent.click(within(oldCard).getByRole('button', { name: 'security.removeDevice' }));
  expect(within(oldCard).getByText('security.removeTotpPrompt')).toBeTruthy();
  expect(screen.getAllByText('security.removeTotpPrompt')).toHaveLength(1);

  const code = within(oldCard).getByPlaceholderText('000000');
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(within(oldCard).getByRole('button', { name: 'security.confirm' }));
  await waitFor(() => expect(mock.post).toHaveBeenCalledWith('/api/devices/old-device/revoke', {
    totpCode: '123456', actorDeviceId: 'current-device',
  }));
  await waitFor(() => expect(screen.queryByText('Old laptop')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'security.showRemovedDevices' }));
  expect(screen.getByText('Old laptop')).toBeTruthy();
});

it('removes an orphaned trusted device from an untrusted session with 2FA', async () => {
  mock.get.mockImplementation((path: string) => {
    if (path === '/api/devices') return Promise.resolve({ data: { devices: [
      device('old-device', 'Old phone'),
      { ...device('current-device', 'New phone'), dmTrustState: 'untrusted' },
    ] } });
    if (path === '/api/security/webauthn/credentials') return Promise.resolve({ data: { credentials: [] } });
    if (path === '/api/security/backup-codes/status') return Promise.resolve({ data: { generated: false } });
    return Promise.reject(new Error(`Unexpected GET ${path}`));
  });
  mock.post.mockImplementation((path: string, body: { actorDeviceId?: string }) => {
    if (path === '/api/devices/old-device/revoke' && body.actorDeviceId) {
      return Promise.reject({ response: { data: { error: 'A trusted device is required to remove another device' } } });
    }
    return Promise.resolve({ data: { success: true } });
  });

  render(<AccountSecuritySection />);
  const oldName = await screen.findByText('Old phone');
  const oldCard = oldName.closest('.rounded') as HTMLElement;
  fireEvent.click(within(oldCard).getByRole('button', { name: 'security.removeDevice' }));
  fireEvent.change(within(oldCard).getByPlaceholderText('000000'), { target: { value: '123456' } });
  fireEvent.click(within(oldCard).getByRole('button', { name: 'security.confirm' }));

  await waitFor(() => expect(mock.post).toHaveBeenCalledWith('/api/devices/old-device/revoke', {
    totpCode: '123456',
  }));
  await waitFor(() => expect(screen.queryByText('Old phone')).toBeNull());
});
