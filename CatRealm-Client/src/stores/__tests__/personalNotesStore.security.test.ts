import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  auth: { user: { id: 'alice', accountType: 'central' }, token: 'token', syncKey: 'sync-key', serverUrl: null },
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../authStore', () => ({
  useAuthStore: { getState: () => h.auth },
  setOnLogoutNotesCallback: vi.fn(),
}));
vi.mock('../../lib/authApi', () => ({ createAuthenticatedApi: () => ({ get: h.get, put: h.put, delete: h.delete }) }));
vi.mock('../../utils/notesCrypto', () => ({
  deriveNotesKey: vi.fn(async () => ({})),
  deriveLocalNotesKey: vi.fn(async () => ({})),
  encryptNoteContent: vi.fn(async () => 'encrypted-note'),
  decryptNoteContent: vi.fn(async () => '{}'),
  encryptWithPin: vi.fn(async () => ({ encrypted: 'pin-note', salt: 'salt' })),
  decryptWithPin: vi.fn(async () => '{}'),
}));

import { usePersonalNotesStore } from '../personalNotesStore';

beforeEach(() => {
  vi.clearAllMocks();
  h.get.mockResolvedValue({ data: { used: 0, limit: 1000 } });
  h.put.mockResolvedValue({ data: {} });
  h.delete.mockResolvedValue({ data: {} });
  usePersonalNotesStore.setState({
    notes: [{ id: 'note-1', title: 'Private', lockType: '2fa', contentSize: 5, createdAt: 1, updatedAt: 1 }],
    activeNoteId: 'note-1', error: null,
  });
});

it('passes the note factor for saves and keeps local content unchanged on server denial', async () => {
  h.put.mockRejectedValueOnce(new Error('denied'));
  const denied = await usePersonalNotesStore.getState().updateNote('note-1', 'Changed', 'body', { totpCode: '123456' });
  expect(denied).toBe(false);
  expect(h.put).toHaveBeenCalledWith('/api/personal-notes/note-1',
    { title: 'Changed', encryptedContent: 'encrypted-note' },
    { headers: { 'X-TOTP-Code': '123456' } });
  expect(usePersonalNotesStore.getState().notes[0].title).toBe('Private');

  const saved = await usePersonalNotesStore.getState().updateNote('note-1', 'Changed', 'body', { totpCode: '654321' });
  expect(saved).toBe(true);
  expect(usePersonalNotesStore.getState().notes[0].title).toBe('Changed');
});

it('passes the note factor for deletion and removes local state only after success', async () => {
  h.delete.mockRejectedValueOnce(new Error('denied'));
  expect(await usePersonalNotesStore.getState().deleteNote('note-1', { totpCode: '123456' })).toBe(false);
  expect(usePersonalNotesStore.getState().notes).toHaveLength(1);
  expect(h.delete).toHaveBeenCalledWith('/api/personal-notes/note-1',
    { headers: { 'X-TOTP-Code': '123456' } });

  expect(await usePersonalNotesStore.getState().deleteNote('note-1', { totpCode: '654321' })).toBe(true);
  expect(usePersonalNotesStore.getState().notes).toHaveLength(0);
});
