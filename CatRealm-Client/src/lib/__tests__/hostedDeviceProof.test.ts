import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AxiosInstance } from 'axios';

vi.mock('../authApi', () => ({ AUTH_BASE: 'https://auth.catrealm.app' }));

import { completeHostedDeviceProof } from '../hostedDeviceProof';

afterEach(() => vi.restoreAllMocks());

describe('hosted device proof on the web', () => {
  it('opens the auth-origin window during the Verify click, before starting the flow', async () => {
    const replace = vi.fn();
    const popup = { closed: false, opener: window, location: { replace }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const post = vi.fn().mockImplementation(async () => {
      expect(open).toHaveBeenCalledOnce();
      expect(popup.opener).toBeNull();
      return { data: { flowId: 'flow-1', url: '/webauthn/device-protection/flow-1?secret=opaque' } };
    });
    const get = vi.fn().mockResolvedValue({ data: { status: 'complete', device: { id: 'device-1' } } });
    const api = { post, get } as unknown as AxiosInstance;

    const result = await completeHostedDeviceProof(api, 'device-1');

    expect(open).toHaveBeenCalledWith('about:blank', '_blank', 'width=520,height=720');
    expect(replace).toHaveBeenCalledWith('https://auth.catrealm.app/webauthn/device-protection/flow-1?secret=opaque');
    expect(get).toHaveBeenCalledWith('/api/security/webauthn/desktop/device-protection/flow-1/status');
    expect(result.id).toBe('device-1');
  });

  it('does not start a proof when the browser blocks the window', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const post = vi.fn();
    await expect(completeHostedDeviceProof({ post } as unknown as AxiosInstance, 'device-1'))
      .rejects.toThrow(/Allow pop-ups/);
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to navigate the passkey window away from Central', async () => {
    const popup = { closed: false, opener: window, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const post = vi.fn().mockResolvedValue({
      data: { flowId: 'flow-1', url: 'https://other.example/collect-passkey?secret=opaque' },
    });
    await expect(completeHostedDeviceProof({ post } as unknown as AxiosInstance, 'device-1'))
      .rejects.toThrow(/invalid auth URL/);
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledOnce();
  });
});
