import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  apiGet: vi.fn(),
  realmPost: vi.fn(),
  centralPost: vi.fn(),
  reconnectClaimedRealm: vi.fn(),
  auth: {
    user: { id: 'central-alice', accountType: 'central' as 'central' | 'local' },
    serverInfo: { accountClaimTotpAuth: true },
  },
  server: {
    activeServerUrl: 'https://realm.example',
    servers: [{ url: 'https://realm.example', token: 'realm-token' }],
    goHome: vi.fn(),
  },
}));

vi.mock('../../../../lib/api', () => ({
  api: { get: mock.apiGet },
  createApi: () => ({ post: mock.realmPost }),
}));
vi.mock('../../../../lib/authApi', () => ({
  createAuthenticatedApi: () => ({ post: mock.centralPost }),
}));
vi.mock('../../../../lib/httpRealmGateway', () => ({ resolveHttpRealm: vi.fn() }));
vi.mock('../../../../stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: typeof mock.auth) => unknown) => selector(mock.auth), { getState: () => mock.auth }),
}));
vi.mock('../../../../stores/serverStore', () => ({
  useServerStore: Object.assign((selector: (state: typeof mock.server) => unknown) => selector(mock.server), { getState: () => mock.server }),
  reconnectClaimedRealm: mock.reconnectClaimedRealm,
}));
vi.mock('../../../auth/QrCodeDisplay', () => ({ QrCodeDisplay: () => <div>Realm QR code</div> }));

import { AccountClaimSection } from '../AccountClaimSection';

function claimAssertion(overrides: Record<string, unknown> = {}) {
  const payload = { type: 'realm_assertion', purpose: 'account_claim', aud: 'https://realm.example',
    iat: Math.floor(Date.now() / 1000), ...overrides };
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.auth.user = { id: 'central-alice', accountType: 'central' };
  mock.server.activeServerUrl = 'https://realm.example';
  mock.server.servers = [{ url: 'https://realm.example', token: 'realm-token' }];
  mock.apiGet.mockResolvedValue({
    accountType: 'central', realmUsername: 'central-alice', centralLinked: true, localMethod: null,
    canClaimLocal: true, canEnrollLocal: true, renamedLocalAliases: [],
  });
  mock.centralPost.mockImplementation((path: string) => Promise.resolve(path === '/api/security/step-up'
    ? { data: { success: true, expiresIn: 300 } }
    : { data: { token: claimAssertion(), audience: 'https://realm.example' } }));
  mock.realmPost.mockResolvedValue({ data: { success: true, reloginRequired: true, username: 'central-alice' } });
  mock.reconnectClaimedRealm.mockResolvedValue(undefined);
});
afterEach(cleanup);

it('requires Central 2FA step-up and a claim-purpose assertion before claiming a local account', async () => {
  render(<AccountClaimSection />);
  fireEvent.change(await screen.findByLabelText('Local username'), { target: { value: 'local-alice' } });
  fireEvent.change(screen.getByLabelText('Local password'), { target: { value: 'local-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Claim local account' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Enter your current six-digit Central authenticator code.');
  expect(mock.centralPost).not.toHaveBeenCalled();
  expect(mock.realmPost).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Central six-digit code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Claim local account' }));
  await waitFor(() => expect(mock.reconnectClaimedRealm).toHaveBeenCalledWith('https://realm.example'));
  expect(mock.centralPost).toHaveBeenNthCalledWith(1, '/api/security/step-up', { totpCode: '123456' }, { signal: expect.any(AbortSignal) });
  expect(mock.centralPost).toHaveBeenNthCalledWith(2, '/api/login/realm-assertion', {
    serverUrl: 'https://realm.example', purpose: 'account_claim',
  }, { signal: expect.any(AbortSignal) });
  expect(mock.realmPost).toHaveBeenCalledWith('/api/auth/account-claim/claim-local', {
    username: 'local-alice', method: 'password', password: 'local-secret', token: expect.any(String),
  }, { signal: expect.any(AbortSignal) });
  expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('Your Realm username is central-alice'));
});

it('rejects a generic Central assertion before sending a Realm mutation', async () => {
  mock.centralPost.mockImplementation((path: string) => Promise.resolve(path === '/api/security/step-up'
    ? { data: { success: true, expiresIn: 300 } }
    : { data: { token: claimAssertion({ purpose: undefined }), audience: 'https://realm.example' } }));
  render(<AccountClaimSection />);
  fireEvent.change(await screen.findByLabelText('Central six-digit code'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('Local username'), { target: { value: 'local-alice' } });
  fireEvent.change(screen.getByLabelText('Local password'), { target: { value: 'local-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Claim local account' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Central did not issue an account-claim assertion'));
  expect(mock.realmPost).not.toHaveBeenCalled();
});

it('shows renamed local aliases and fills the exact alias for claim', async () => {
  mock.apiGet.mockResolvedValue({
    accountType: 'central', realmUsername: 'central-alice', centralLinked: true, localMethod: null,
    canClaimLocal: true, canEnrollLocal: true, renamedLocalAliases: ['central-alice_local'],
  });
  render(<AccountClaimSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'central-alice_local' }));
  expect(screen.getByLabelText('Local username')).toHaveProperty('value', 'central-alice_local');
});

it('explains that a local session must first be signed in through Central', async () => {
  mock.auth.user = { id: 'local-alice', accountType: 'local' };
  mock.apiGet.mockResolvedValue({
    accountType: 'local', realmUsername: 'local-alice', centralLinked: false, localMethod: 'password',
    canClaimLocal: false, canEnrollLocal: false,
  });
  render(<AccountClaimSection />);
  expect(await screen.findByText(/To claim it with Central, sign in to Central/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Claim local account' })).toBeNull();
  expect(mock.centralPost).not.toHaveBeenCalled();
});

it('shows a read-only status when signed in through a Central account’s local fallback', async () => {
  mock.auth.user = { id: 'central-realm-row', accountType: 'local' };
  mock.apiGet.mockResolvedValue({
    accountType: 'central', realmUsername: 'central-alice', centralLinked: true,
    localMethod: 'totp', canClaimLocal: false, canEnrollLocal: false, renamedLocalAliases: [],
  });
  render(<AccountClaimSection />);
  expect(await screen.findByText('Signed in with Realm-local fallback')).toBeTruthy();
  expect(screen.getByText(/Sign in through Central to claim another local account/)).toBeTruthy();
  expect(screen.queryByLabelText('Central six-digit code')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Claim local account' })).toBeNull();
});

it('clears the prior Realm credentials before showing a newly selected Realm', async () => {
  const { rerender } = render(<AccountClaimSection />);
  fireEvent.change(await screen.findByLabelText('Local username'), { target: { value: 'old-realm-local' } });
  fireEvent.change(screen.getByLabelText('Local password'), { target: { value: 'old-realm-secret' } });
  fireEvent.change(screen.getByLabelText('Central six-digit code'), { target: { value: '123456' } });

  mock.server.activeServerUrl = 'https://new-realm.example';
  mock.server.servers = [{ url: 'https://new-realm.example', token: 'new-realm-token' }];
  let finishLoad!: (value: unknown) => void;
  mock.apiGet.mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve; }));
  rerender(<AccountClaimSection />);
  expect(screen.getByText('Loading account claim status…')).toBeTruthy();
  expect(screen.queryByLabelText('Local password')).toBeNull();

  await act(async () => finishLoad({
    accountType: 'central', realmUsername: 'central-alice', centralLinked: true, localMethod: null,
    canClaimLocal: true, canEnrollLocal: true, renamedLocalAliases: [],
  }));
  expect((screen.getByLabelText('Local username') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Local password') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Central six-digit code') as HTMLInputElement).value).toBe('');
});

it('aborts an in-flight claim when the Realm changes before Central verification finishes', async () => {
  let finishStepUp!: (value: { data: { success: boolean; expiresIn: number } }) => void;
  mock.centralPost.mockImplementation((path: string) => path === '/api/security/step-up'
    ? new Promise((resolve) => { finishStepUp = resolve; })
    : Promise.resolve({ data: { token: claimAssertion(), audience: 'https://realm.example' } }));
  const { rerender } = render(<AccountClaimSection />);
  fireEvent.change(await screen.findByLabelText('Local username'), { target: { value: 'old-realm-local' } });
  fireEvent.change(screen.getByLabelText('Local password'), { target: { value: 'old-realm-secret' } });
  fireEvent.change(screen.getByLabelText('Central six-digit code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Claim local account' }));
  await waitFor(() => expect(mock.centralPost).toHaveBeenCalledTimes(1));
  const signal = mock.centralPost.mock.calls[0][2].signal as AbortSignal;
  expect(signal.aborted).toBe(false);

  mock.server.activeServerUrl = 'https://new-realm.example';
  mock.server.servers = [{ url: 'https://new-realm.example', token: 'new-realm-token' }];
  rerender(<AccountClaimSection />);
  expect(signal.aborted).toBe(true);
  await act(async () => finishStepUp({ data: { success: true, expiresIn: 300 } }));
  expect(mock.centralPost).toHaveBeenCalledTimes(1);
  expect(mock.realmPost).not.toHaveBeenCalled();
  expect(mock.server.goHome).not.toHaveBeenCalled();
});
