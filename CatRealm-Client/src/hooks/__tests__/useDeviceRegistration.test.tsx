import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  register: vi.fn(),
  ensure: vi.fn(),
  notice: vi.fn(),
  post: vi.fn(),
  authenticate: vi.fn(),
}));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: (select: (state: { token: string; user: { id: string; accountType: string } }) => unknown) =>
    select({ token: 'session', user: { id: 'alice', accountType: 'central' } }),
}));
vi.mock('../../lib/deviceIdentity', () => ({ registerCurrentDevice: mock.register }));
vi.mock('../../lib/dmKeyVault', () => ({ ensureDMVaultReady: mock.ensure, refreshLegacyDMKeyNotice: mock.notice }));
vi.mock('../../lib/authApi', () => ({ createAuthenticatedApi: () => ({ post: mock.post }) }));
vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: mock.authenticate }));
vi.mock('../../messaging/crypto/dmKeyStore', () => ({ syncKnownConversationKeys: vi.fn() }));

import { useDeviceRegistration } from '../useDeviceRegistration';

function Harness() {
  useDeviceRegistration();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  mock.register.mockReset();
  mock.ensure.mockReset();
  mock.notice.mockReset();
  mock.post.mockReset();
  mock.authenticate.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('reports an unopened vault and retries registration without another sign-in', async () => {
  mock.register.mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValue({ id: 'device', proofRequiredOnLaunch: false, deviceSecurity: 'software_protected' });
  mock.ensure.mockResolvedValueOnce(null).mockResolvedValue({});
  render(<Harness />);
  await act(async () => { await Promise.resolve(); });
  expect(mock.notice).toHaveBeenCalledOnce();
  expect(mock.register).toHaveBeenCalledTimes(1);
  expect(mock.ensure).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(mock.register).toHaveBeenCalledTimes(2);
  expect(mock.ensure).toHaveBeenCalledTimes(2);
});

it('retries vault opening without repeatedly registering an existing device', async () => {
  mock.register.mockResolvedValue({ id: 'device', proofRequiredOnLaunch: false, deviceSecurity: 'software_protected' });
  mock.ensure.mockResolvedValueOnce(null).mockResolvedValue({});
  render(<Harness />);
  await act(async () => { await Promise.resolve(); });
  expect(mock.register).toHaveBeenCalledTimes(1);
  expect(mock.ensure).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(mock.register).toHaveBeenCalledTimes(1);
  expect(mock.ensure).toHaveBeenCalledTimes(2);
});

it('still performs launch proof when the vault cannot open before proof', async () => {
  mock.register.mockResolvedValue({ id: 'device', proofRequiredOnLaunch: true, deviceSecurity: 'passkey_protected' });
  mock.ensure.mockResolvedValueOnce(null).mockResolvedValue({});
  mock.post.mockResolvedValueOnce({ data: { challenge: 'challenge' } }).mockResolvedValueOnce({ data: {} });
  mock.authenticate.mockResolvedValue({ id: 'credential' });
  render(<Harness />);
  await act(async () => { await Promise.resolve(); });
  expect(mock.post).toHaveBeenCalledWith('/api/devices/device/proof/options', {});
  expect(mock.post).toHaveBeenCalledWith('/api/devices/device/proof/verify', { credential: { id: 'credential' } });
  expect(mock.ensure).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem('catrealm.launch-proof.device')).toBe('1');
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(mock.register).toHaveBeenCalledTimes(1);
});
