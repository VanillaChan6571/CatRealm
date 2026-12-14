import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  localLogin: vi.fn(),
  clearError: vi.fn(),
  auth: {
    localLogin: vi.fn(),
    serverInfo: { accountClaimTotpAuth: true },
    serverUrl: 'https://realm.example',
    loading: false,
    error: null,
    clearError: vi.fn(),
  },
}));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => mock.auth }));

import { LocalLoginForm } from '../LocalLoginForm';

beforeEach(() => {
  vi.clearAllMocks();
  mock.auth.localLogin = mock.localLogin;
  mock.auth.clearError = mock.clearError;
});
afterEach(cleanup);

it('sends an explicit Central fallback choice only when that choice is selected', () => {
  const changeChoice = vi.fn();
  const { rerender } = render(<LocalLoginForm accountChoice="local" onAccountChoiceChange={changeChoice} />);
  fireEvent.click(screen.getByRole('button', { name: 'Central fallback' }));
  expect(changeChoice).toHaveBeenCalledWith('central_fallback');

  rerender(<LocalLoginForm accountChoice="central_fallback" onAccountChoiceChange={changeChoice} />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Alice' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fallback-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log In' }));
  expect(mock.localLogin).toHaveBeenCalledWith('Alice', 'fallback-password', 'password', 'central_fallback');
});

it('keeps ordinary local login separate from Central fallback', () => {
  render(<LocalLoginForm />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Alice_local' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'local-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log In' }));
  expect(mock.localLogin).toHaveBeenCalledWith('Alice_local', 'local-password', 'password', undefined);
});
