import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useUIStore } from '../../../stores/uiStore';
import { ProfileMutualFriends } from '../ProfileMutualFriends';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../../lib/authApi', () => ({
  AUTH_BASE: 'https://central.example',
  createAuthenticatedApi: () => api,
}));

const originalOpenModal = useUIStore.getState().openModal;

afterEach(() => {
  api.get.mockReset();
  useUIStore.setState({ openModal: originalOpenModal });
});

describe('ProfileMutualFriends', () => {
  it('shows mutual friends and opens a selected Central profile', async () => {
    const openModal = vi.fn();
    useUIStore.setState({ openModal });
    api.get.mockResolvedValue({ data: [
      { id: 'friend-1', username: 'mochi', displayName: 'Mochi', avatar: '/uploads/avatars/mochi.png' },
    ] });

    render(<ProfileMutualFriends centralId="target-1" />);
    expect(screen.getByRole('status').textContent).toContain('Loading mutual friends');
    const friend = await screen.findByRole('button', { name: /Mochi/ });
    expect(api.get).toHaveBeenCalledWith('/api/friends/mutual/target-1');
    expect(screen.getByText('Mutual friends — 1')).toBeTruthy();
    fireEvent.click(friend);
    expect(openModal).toHaveBeenCalledWith('profileView', { userId: 'friend-1', profileContext: 'central' });
  });

  it('does not show a previous profile’s friends after switching people', async () => {
    let resolveFirst!: (value: { data: unknown[] }) => void;
    let resolveSecond!: (value: { data: unknown[] }) => void;
    api.get
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const { rerender } = render(<ProfileMutualFriends centralId="first" />);
    rerender(<ProfileMutualFriends centralId="second" />);
    await act(async () => {
      resolveFirst({ data: [{ id: 'old', username: 'old-friend', displayName: null, avatar: null }] });
    });
    expect(screen.queryByText('old-friend')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Loading mutual friends');

    await act(async () => {
      resolveSecond({ data: [{ id: 'new', username: 'new-friend', displayName: null, avatar: null }] });
    });
    await waitFor(() => expect(screen.getByText('new-friend')).toBeTruthy());
    expect(screen.queryByText('old-friend')).toBeNull();
  });
});
