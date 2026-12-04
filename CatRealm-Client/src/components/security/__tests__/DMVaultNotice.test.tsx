import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  status: { reason: 'Old plaintext DM key copies have unknown ownership.', issue: 'legacy' },
  diagnostics: { entries: 2, plausibleKeys: 1, accountMarker: 'different', deviceMarker: 'missing', sessionMarker: 'matches' },
  dismiss: vi.fn(),
  review: vi.fn(),
  secure: vi.fn(),
}));
vi.mock('../../../lib/dmKeyVault', () => ({
  useDMVaultStatus: (select: (state: typeof h.status) => unknown) => select(h.status),
  getLegacyDMKeyDiagnostics: () => h.diagnostics,
  dismissLegacyDMKeyNotice: h.dismiss,
  reviewLegacyDMConversations: h.review,
  secureVerifiedLegacyDMKeys: h.secure,
}));
vi.mock('../../ui/Modal', () => ({ Modal: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) => open ? <div role="dialog" aria-label={title}>{children}</div> : null }));
import { DMVaultNotice } from '../DMVaultNotice';

afterEach(cleanup);

it('explains the unresolved old copies without routing to device trust settings', () => {
  render(<DMVaultNotice />);
  fireEvent.click(screen.getByRole('button', { name: 'Review old keys' }));
  expect(screen.getByRole('dialog', { name: 'Old DM key copies' })).toBeTruthy();
  expect(screen.getByText(/Old-key storage entries on this installation: 2/)).toBeTruthy();
  expect(screen.getByText(/Account marker: different. Device marker: missing. Saved session: matches/)).toBeTruthy();
  expect(screen.getByText(/Account & Security does not resolve ownership/)).toBeTruthy();
  expect(screen.getByText(/does not automatically move or delete these old copies/)).toBeTruthy();
  expect(screen.getByText(/old copies remain unencrypted/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' }));
  expect(h.dismiss).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Open Account & Security' })).toBeNull();
});

it('shows verified DM usernames while leaving unmatched old entries unnamed', async () => {
  h.review.mockResolvedValueOnce({ entries: 2, matches: [{ username: 'friend', entries: 1 }], unidentified: 1 });
  render(<DMVaultNotice />);
  fireEvent.click(screen.getByRole('button', { name: 'Review old keys' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show matching DM usernames' }));
  expect(await screen.findByText('@friend: 1 old key entry')).toBeTruthy();
  expect(screen.getByText('1 entry could not be matched to a DM in this account.')).toBeTruthy();
  expect(h.review).toHaveBeenCalledOnce();
});

it('requires a conversation review before offering verified key migration', async () => {
  h.review.mockResolvedValue({ entries: 1, matches: [{ username: 'friend', entries: 1 }], unidentified: 0 });
  h.secure.mockResolvedValueOnce({ secured: 1, remaining: 0 });
  render(<DMVaultNotice />);
  fireEvent.click(screen.getByRole('button', { name: 'Review old keys' }));
  const secureButton = screen.getByRole('button', { name: 'Secure verified keys' }) as HTMLButtonElement;
  expect(secureButton.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Show matching DM usernames' }));
  expect(await screen.findByText('@friend: 1 old key entry')).toBeTruthy();
  expect(secureButton.disabled).toBe(false);
  fireEvent.click(secureButton);
  expect(await screen.findByText(/Secured 1 old key copy; 0 still need review/)).toBeTruthy();
  expect(h.secure).toHaveBeenCalledOnce();
});
