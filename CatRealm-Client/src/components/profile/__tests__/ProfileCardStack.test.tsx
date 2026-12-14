import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Profile } from '../../../types';
import type { ProfileCardConfig } from '../../../lib/profileCards';
import { ProfileCardStack } from '../ProfileCardStack';

const profile = {
  id: 'u1',
  username: 'mochi',
  role: 'member',
  avatar: null,
  bio: 'hi',
  accountType: 'central',
  socialProfileConfig: { favoriteRealm: null, links: [] },
} as Profile;

const slots = { bio: <p>Bio text</p>, memberSince: <p>Since 2025</p>, activity: null, notes: null };

function cardTitles(container: HTMLElement) {
  return [...container.querySelectorAll('[aria-hidden="false"] > div:first-child p')].map((node) => node.textContent);
}

describe('ProfileCardStack', () => {
  it('shows saved order, skips hidden and empty cards, and renders text cards for viewers', () => {
    const cards: ProfileCardConfig[] = [
      { id: 'custom-abcd', title: 'Schedule', text: 'Live Thursdays' },
      { id: 'socials', hidden: true },
      { id: 'about' },
    ];
    const { container } = render(
      <ProfileCardStack heading="Cards" profile={profile} cards={cards} slots={slots} canCustomize={false} saveBlockedReason={null} onSave={vi.fn()} />,
    );
    // activity (nothing playing) and realm (none picked) have nothing to show.
    expect(cardTitles(container)).toEqual(['Schedule', 'About']);
    expect(screen.getByText('Live Thursdays')).toBeTruthy();
    expect(screen.queryByText('Customize')).toBeNull();
  });

  it('lets the owner reorder, hide and add a card, then saves the normalized layout', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCardStack heading="Cards" profile={profile} cards={null} slots={slots} canCustomize saveBlockedReason={null} onSave={onSave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Socials up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide About' }));
    fireEvent.click(screen.getByRole('button', { name: /Add text card/ }));
    fireEvent.change(screen.getByLabelText('Card title'), { target: { value: 'Schedule' } });
    fireEvent.click(screen.getByRole('button', { name: /Add text card/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save cards' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const { cards: saved, links, favoriteRealm } = onSave.mock.calls[0][0] as { cards: ProfileCardConfig[]; links: unknown[]; favoriteRealm: unknown };
    expect(links).toEqual([]);
    expect(favoriteRealm).toBeNull();
    // The second, empty text card is dropped.
    expect(saved.map((card) => card.id).slice(0, 4)).toEqual(['about', 'socials', 'activity', 'realm']);
    expect(saved[0]).toEqual({ id: 'about', hidden: true });
    expect(saved).toHaveLength(5);
    expect(saved[4]).toMatchObject({ title: 'Schedule', text: null });
    expect(saved[4].id).toMatch(/^custom-/);
  });

  it('edits and saves social links from the Socials card, refusing non-channel links', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCardStack heading="Cards" profile={profile} cards={null} slots={slots} canCustomize saveBlockedReason={null} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));

    fireEvent.change(screen.getByLabelText('Twitch channel'), { target: { value: 'https://example.com/me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cards' }));
    expect(await screen.findByText(/Use a Twitch channel link/)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Twitch channel'), { target: { value: 'https://twitch.tv/mochi' } });
    fireEvent.change(screen.getByLabelText(/YouTube channel$/), { target: { value: 'https://m.youtube.com/@mochi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cards' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].links).toEqual([
      { type: 'youtube', url: 'https://www.youtube.com/@mochi', label: null, image: null, banner: null, verified: null },
      { type: 'twitch', url: 'https://twitch.tv/mochi' },
    ]);
  });

  it('blocks saving with the given reason', () => {
    const onSave = vi.fn();
    render(<ProfileCardStack heading="Cards" profile={profile} cards={null} slots={slots} canCustomize saveBlockedReason="Central only." onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByText('Central only.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save cards' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
