import { beforeEach, describe, expect, it, vi } from 'vitest';

const claim = vi.hoisted(() => ({
  serverUrl: 'https://realm.example:40349',
  post: vi.fn(),
  updateServerToken: vi.fn(),
}));

vi.mock('../../lib/api', () => ({
  createApi: () => ({ defaults: { baseURL: claim.serverUrl }, post: claim.post }),
}));

import { setUpdateServerTokenCallback, useAuthStore } from '../authStore';
import { loadSession, saveSession } from '../../utils/token';

describe('claiming realm ownership', () => {
  beforeEach(() => {
    localStorage.clear();
    claim.post.mockReset();
    claim.updateServerToken.mockReset();
    setUpdateServerTokenCallback(claim.updateServerToken);
    useAuthStore.setState({
      serverUrl: claim.serverUrl,
      token: null,
      syncKey: null,
      user: null,
      isAuthenticated: false,
      loading: false,
      error: null,
    });
  });

  it('keeps the Central account and tour state while refreshing owner permissions and the realm token', async () => {
    const centralUser = {
      id: 'central-user', username: 'cat', accountType: 'central' as const,
      avatar: '/avatar.png', onboardingCompleted: false, role: 'member',
      isOwner: false, permissions: 0,
    };
    useAuthStore.setState({ user: centralUser, token: 'central-session', syncKey: 'sync-key', isAuthenticated: true });
    saveSession('central-session', null, centralUser, 'sync-key', true);
    claim.post.mockResolvedValue({ data: {
      token: 'owner-realm-token',
      user: { id: 'realm-user', username: 'cat', accountType: 'central', role: 'owner',
        isOwner: true, permissions: 123, permissionKeys: ['ADMINISTRATOR'] },
    } });

    await useAuthStore.getState().claimAdmin('setup-token');

    const state = useAuthStore.getState();
    expect(state.user).toMatchObject({
      id: 'central-user', serverUserId: 'realm-user', avatar: '/avatar.png',
      onboardingCompleted: false, role: 'owner', isOwner: true,
      permissions: 123, permissionKeys: ['ADMINISTRATOR'],
    });
    expect(state.token).toBe('central-session');
    expect(claim.updateServerToken).toHaveBeenCalledWith(claim.serverUrl, 'owner-realm-token');
    expect(loadSession()).toMatchObject({
      token: 'central-session', syncKey: 'sync-key',
      user: { id: 'central-user', role: 'owner', isOwner: true, onboardingCompleted: false },
    });
  });

  it('preserves local onboarding and profile fields when the claim response omits them', async () => {
    const localUser = {
      id: 'realm-user', username: 'cat', accountType: 'local' as const,
      avatar: '/avatar.png', onboardingCompleted: false, role: 'member',
      isOwner: false, permissions: 0,
    };
    useAuthStore.setState({ user: localUser, token: 'member-realm-token', isAuthenticated: true });
    saveSession('member-realm-token', claim.serverUrl, localUser, null, true);
    claim.post.mockResolvedValue({ data: {
      token: 'owner-realm-token',
      user: { id: 'realm-user', username: 'cat', accountType: 'local', role: 'owner',
        isOwner: true, permissions: 123 },
    } });

    await useAuthStore.getState().claimAdmin('setup-token');

    expect(useAuthStore.getState().user).toMatchObject({
      id: 'realm-user', avatar: '/avatar.png', onboardingCompleted: false,
      role: 'owner', isOwner: true, permissions: 123,
    });
    expect(loadSession()).toMatchObject({
      token: 'owner-realm-token', serverUrl: claim.serverUrl,
      user: { id: 'realm-user', onboardingCompleted: false, isOwner: true },
    });
  });
});
