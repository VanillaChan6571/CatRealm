import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), changed: vi.fn() }));
vi.mock('../../../../lib/api', () => ({
  api: { get: mock.get, patch: mock.patch },
  createApi: () => ({ post: vi.fn(), delete: vi.fn() }),
}));
vi.mock('../../../../lib/expressionEvents', () => ({ notifyExpressionsChanged: mock.changed }));
vi.mock('../../../../stores/authStore', () => ({
  useAuthStore: (selector: (state: { serverUrl: string }) => unknown) => selector({ serverUrl: 'https://realm.example' }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => ({
    'admin.maxEmotes': 'Emotes',
    'admin.expressionNamePlaceholder': 'Expression name',
    'admin.renameExpressionButton': 'Rename',
    'common.save': 'Save',
    'common.cancel': 'Cancel',
  })[key as 'admin.maxEmotes'] ?? key }),
}));

import { ExpressionsSection } from '../ExpressionsSection';

const expression = {
  id: 'emote-1', name: 'wave', type: 'emotes', file_url: '/ugc/expressions/wave.png',
  mime_type: 'image/png', file_size: 123, created_by: 'admin', created_at: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  mock.get.mockImplementation((path: string) => Promise.resolve(path === '/api/expressions' ? [expression] : {}));
  mock.patch.mockResolvedValue({ ...expression, name: 'hello', aliases: ['wave'] });
});
afterEach(cleanup);

it('lets an admin rename an emote and refreshes local expression resolution', async () => {
  render(<ExpressionsSection />);
  expect(await screen.findByText('wave')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Expression name: wave' }), { target: { value: 'hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(mock.patch).toHaveBeenCalledWith('/api/expressions/emote-1', { name: 'hello' }));
  expect(await screen.findByText('hello')).toBeTruthy();
  expect(mock.changed).toHaveBeenCalledWith('https://realm.example');
});
