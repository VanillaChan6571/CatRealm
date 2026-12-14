import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ status: vi.fn(), propose: vi.fn(), accept: vi.fn(), cancel: vi.fn(),
  register: vi.fn(), post: vi.fn(), mark: vi.fn(), loadMessages: vi.fn(), canInitiate: vi.fn(), socket: vi.fn() }));
vi.mock('../../../lib/authApi', () => ({ AUTH_BASE: 'https://central.test', createAuthenticatedApi: () => ({ post: h.post }) }));
vi.mock('../../../lib/deviceIdentity', () => ({ getLocalDeviceId: () => 'alice-device', registerCurrentDevice: h.register }));
vi.mock('../../../lib/socket', () => ({ getSocket: h.socket }));
vi.mock('../../../stores/authStore', () => {
  const useAuthStore = Object.assign((selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: 'alice' } }),
    { getState: () => ({ user: { id: 'alice' } }) });
  return { useAuthStore };
});
vi.mock('../../../stores/dmStore', () => ({ useDMStore: { getState: () => ({ loadMessages: h.loadMessages }) } }));
vi.mock('../../../messaging/crypto/dmKeyStore', () => ({
  getDMV3UpgradeStatus: h.status,
  activeDMSuite: (manifest: { activeSuite: string | null }) => manifest.activeSuite,
  canInitiateDMV3: h.canInitiate,
  proposeDMV3Upgrade: h.propose, acceptDMV3Upgrade: h.accept, cancelDMV3Upgrade: h.cancel,
  useDMKeyHealthStore: { getState: () => ({ markConversationKeysUpdated: h.mark }) },
}));

import { DMV3UpgradeBanner } from '../DMV3UpgradeBanner';

const v2Manifest = { conversationId: 'conversation', activeSuite: 'v2', activeKeyVersion: 1,
  devices: [{ id: 'alice-device', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'x', dmPqPublicKey: 'pq' },
    { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'x', dmPqPublicKey: 'pq' }] };
const overLimitManifest = { ...v2Manifest, devices: [
  ...v2Manifest.devices,
  ...Array.from({ length: 31 }, (_, index) => ({ ...v2Manifest.devices[0], id: `alice-extra-${index}` })),
] };

beforeEach(() => {
  vi.clearAllMocks();
  h.propose.mockResolvedValue(undefined);
  h.accept.mockResolvedValue(undefined);
  h.cancel.mockResolvedValue(undefined);
  h.loadMessages.mockResolvedValue(undefined);
  h.register.mockReset().mockResolvedValue(undefined);
  h.post.mockReset().mockResolvedValue({ data: { success: true } });
  h.canInitiate.mockReturnValue(true);
  h.socket.mockReturnValue(null);
});
afterEach(() => cleanup());

describe('V3 DM upgrade banner', () => {
  it('suggests V3 for an active V2 DM and explains that history stays readable', async () => {
    h.status.mockResolvedValue({ manifest: v2Manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText('Upgrade this DM to V3')).toBeTruthy();
    expect(screen.getByText(/Your V2 messages stay readable/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Upgrade to V3' }));
    await waitFor(() => expect(h.propose).toHaveBeenCalledWith('conversation'));
  });

  it('allows upgrading with one ready device per person while warning older devices', async () => {
    const manifest = { ...v2Manifest, devices: [...v2Manifest.devices,
      { ...v2Manifest.devices[0], id: 'alice-v2', dmPqPublicKey: null }] };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText(/1 older trusted device across both accounts cannot read new V3 messages until updated/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Upgrade to V3' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('identifies which participant still needs a trusted V3-ready device', async () => {
    const manifest = { ...v2Manifest, participantUserIds: ['alice', 'bob'], devices: [
      v2Manifest.devices[0], { ...v2Manifest.devices[1], dmPqPublicKey: null },
    ] };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText('Bob needs a trusted V3-ready device to upgrade.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
  });

  it('identifies when this account needs V3 setup and preserves its setup action', async () => {
    const manifest = { ...v2Manifest, participantUserIds: ['alice', 'bob'], devices: [
      { ...v2Manifest.devices[0], dmPqPublicKey: null }, v2Manifest.devices[1],
    ] };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText('Your account needs a trusted V3-ready device to upgrade.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up V3 on this device' })).toBeTruthy();
    expect(screen.queryByText(/older trusted device/)).toBeNull();
  });

  it('adds a V3 key after inline 2FA step-up without replacing device trust', async () => {
    const manifest = { ...v2Manifest, participantUserIds: ['alice', 'bob'], devices: [
      { ...v2Manifest.devices[0], dmPqPublicKey: null }, v2Manifest.devices[1],
    ] };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    h.register.mockRejectedValueOnce({ response: { data: { code: 'STEP_UP_REQUIRED' } } });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up V3 on this device' }));
    expect(await screen.findByText(/Enter your six-digit authenticator code/)).toBeTruthy();
    const verify = screen.getByRole('button', { name: 'Verify and add V3 key' }) as HTMLButtonElement;
    expect(verify.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Six-digit authenticator code'), { target: { value: '123456' } });
    expect(verify.disabled).toBe(false);
    fireEvent.click(verify);
    await waitFor(() => expect(h.register).toHaveBeenCalledTimes(2));
    expect(h.post).toHaveBeenCalledWith('/api/security/step-up', { totpCode: '123456' });
    await waitFor(() => expect(screen.queryByLabelText('Six-digit authenticator code')).toBeNull());
  });

  it('blocks proposing from a local V2-only device even when both people have other V3-ready devices', async () => {
    const manifest = { ...v2Manifest, devices: [
      { ...v2Manifest.devices[0], dmPqPublicKey: null },
      { ...v2Manifest.devices[0], id: 'alice-v3' },
      v2Manifest.devices[1],
    ] };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);

    const upgrade = await screen.findByRole('button', { name: 'Upgrade to V3' }) as HTMLButtonElement;
    expect(upgrade.disabled).toBe(true);
    expect(screen.getByText('Set up V3 keys on this device before upgrading.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up V3 on this device' })).toBeTruthy();
    fireEvent.click(upgrade);
    expect(h.propose).not.toHaveBeenCalled();
  });

  it('blocks accepting from an untrusted local device despite other ready devices', async () => {
    const manifest = { ...v2Manifest, devices: [
      { ...v2Manifest.devices[0], dmTrustState: 'untrusted' },
      { ...v2Manifest.devices[0], id: 'alice-v3' },
      v2Manifest.devices[1],
    ] };
    h.status.mockResolvedValue({ manifest, proposal: { proposalId: 'proposal', proposerUserId: 'bob' },
      canAccept: true, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);

    const accept = await screen.findByRole('button', { name: 'Accept V3 upgrade' }) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    expect(screen.getByText('Trust this device before upgrading to V3.')).toBeTruthy();
    fireEvent.click(accept);
    expect(h.accept).not.toHaveBeenCalled();
  });

  it('shows a peer acceptance action for a pending proposal', async () => {
    h.status.mockResolvedValue({ manifest: v2Manifest, proposal: { proposalId: 'proposal', proposerUserId: 'bob' },
      canAccept: true, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept V3 upgrade' }));
    await waitFor(() => expect(h.accept).toHaveBeenCalledWith('conversation', 'proposal'));
  });

  it('hides the suggestion once V3 is active', async () => {
    h.status.mockResolvedValue({ manifest: { ...v2Manifest, activeSuite: 'v3', activeKeyVersion: 2 },
      proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    await waitFor(() => expect(h.status).toHaveBeenCalled());
    expect(screen.queryByText('Upgrade this DM to V3')).toBeNull();
  });

  it('offers V3 setup to a trusted device that still has only its V2 key', async () => {
    h.status.mockResolvedValue({ manifest: { ...v2Manifest, activeSuite: 'v3', activeKeyVersion: 2,
      devices: [{ ...v2Manifest.devices[0], dmPqPublicKey: null }, v2Manifest.devices[1]] },
      proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText(/This device needs a V3 key before it can decrypt new messages/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up V3 on this device' })).toBeTruthy();
  });

  it('identifies when neither account has a trusted V3-ready device', async () => {
    const manifest = { ...v2Manifest, participantUserIds: ['alice', 'bob'], devices: v2Manifest.devices.map((device) => ({
      ...device, dmPqPublicKey: null,
    })) };
    h.status.mockResolvedValue({ manifest, proposal: null, canAccept: false, verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText('You and Bob each need a trusted V3-ready device to upgrade.')).toBeTruthy();
  });

  it('blocks a V3 proposal above the trusted-device cap and opens device management', async () => {
    const onOpenAccountSecurity = vi.fn();
    h.status.mockResolvedValue({ manifest: overLimitManifest, proposal: null, canAccept: false,
      verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob"
      onOpenAccountSecurity={onOpenAccountSecurity} />);
    expect(await screen.findByText(/this DM has 33 V3-ready devices/i)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Upgrade to V3' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Manage devices' }));
    expect(onOpenAccountSecurity).toHaveBeenCalledOnce();
    expect(h.propose).not.toHaveBeenCalled();
  });

  it('blocks acceptance above the trusted-device cap', async () => {
    h.status.mockResolvedValue({ manifest: overLimitManifest,
      proposal: { proposalId: 'proposal', proposerUserId: 'bob' }, canAccept: true,
      verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect((await screen.findByRole('button', { name: 'Accept V3 upgrade' }) as HTMLButtonElement).disabled).toBe(true);
    expect(h.accept).not.toHaveBeenCalled();
  });

  it('hides V3 initiation in a stable build', async () => {
    h.canInitiate.mockReturnValue(false);
    h.status.mockResolvedValue({ manifest: v2Manifest, proposal: null, canAccept: false,
      verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    await waitFor(() => expect(h.status).toHaveBeenCalled());
    expect(screen.queryByText('Upgrade this DM to V3')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();
  });

  it('clears a stale upgrade status on manifest failure and retries it', async () => {
    const socket = { on: vi.fn(), off: vi.fn() };
    h.socket.mockReturnValue(socket);
    h.status.mockResolvedValueOnce({ manifest: v2Manifest, proposal: null, canAccept: false,
      verificationPending: false, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Upgrade to V3' })).toBeTruthy();

    h.status.mockRejectedValueOnce(new Error('The DM encryption version moved backward.'));
    const keyUpdate = socket.on.mock.calls.find(([event]) => event === 'dm:keys:updated')?.[1];
    expect(keyUpdate).toBeTypeOf('function');
    keyUpdate();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',
      expect.stringContaining('The DM encryption version moved backward.'));
    expect(screen.queryByRole('button', { name: 'Upgrade to V3' })).toBeNull();

    h.status.mockResolvedValueOnce({ manifest: v2Manifest, proposal: null, canAccept: false,
      verificationPending: false, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Retry status check' }));
    expect(await screen.findByRole('button', { name: 'Upgrade to V3' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retains an active V3 verification warning in a stable build', async () => {
    h.canInitiate.mockReturnValue(false);
    h.status.mockResolvedValue({ manifest: { ...v2Manifest, activeSuite: 'v3', activeKeyVersion: 2 },
      proposal: null, canAccept: false, verificationPending: true, error: null });
    render(<DMV3UpgradeBanner conversationId="conversation" otherUsername="Bob" onOpenAccountSecurity={vi.fn()} />);
    expect(await screen.findByText(/V3 is active.*verify both upgrade approvals/)).toBeTruthy();
  });
});
