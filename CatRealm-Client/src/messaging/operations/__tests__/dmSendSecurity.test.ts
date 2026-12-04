import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  post: vi.fn(), patch: vi.fn(), key: vi.fn(), manifest: vi.fn(), v2: vi.fn(),
  saveMessage: vi.fn(), saveConversation: vi.fn(),
}));
vi.mock('../../../lib/authApi', () => ({ authApi: { post: h.post, patch: h.patch } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: { getState: () => ({
  user: { id: 'alice', username: 'alice' }, token: 'fixture-token', syncKey: null, serverUrl: null,
}) } }));
vi.mock('../../persistence/dmStorage', () => ({ saveMessage: h.saveMessage, saveConversation: h.saveConversation }));
vi.mock('../../crypto/dmKeyStore', () => ({ getConversationSecretForSend: h.key, fetchDMKeyManifest: h.manifest }));
vi.mock('../../crypto/dmCrypto', () => ({ encryptDMV2: h.v2 }));
vi.mock('../../crypto/notificationPreviewCrypto', () => ({ encryptNotificationPreviewForDevice: vi.fn() }));
vi.mock('../../dm/dmHelpers', () => ({ getAuthHeader: () => ({}) }));
import { createDMOperationsSlice } from '../dmOperationsSlice';
import type { DMGet, DMSet } from '../../dm/dmHelpers';

beforeEach(() => {
  vi.clearAllMocks(); h.key.mockResolvedValue(null);
  h.saveMessage.mockReset().mockResolvedValue(undefined);
  h.saveConversation.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
describe('DM encryption send boundary', () => {
  const state = () => ({ conversations: [{ id: 'conversation', otherUserId: 'bob' }],
    messagesByConversation: { conversation: [{ id: 'message', conversationId: 'conversation' }] } });
  it('waits for secure setup without encrypting or uploading a new message/attachment', async () => {
    const set = vi.fn(); const operations = createDMOperationsSlice(set, state as unknown as DMGet);
    await expect(operations.sendMessage('bob', 'private', new File(['private'], 'file.txt'))).rejects.toThrow('approved device');
    expect(h.v2).not.toHaveBeenCalled();
    expect(h.post).not.toHaveBeenCalled(); expect(h.manifest).not.toHaveBeenCalled();
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ loading: false }));
  });
  it('requires a V2 key when editing existing messages', async () => {
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    await expect(operations.editMessage('message', 'private edit')).rejects.toThrow('approved device');
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('edits with a V2 key and no account sync key', async () => {
    h.key.mockResolvedValue({ secret: 'v2-secret', keyVersion: 1 });
    h.v2.mockResolvedValue('encrypted-v2');
    h.patch.mockResolvedValue({ data: {} });
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);

    await expect(operations.editMessage('message', 'private edit')).resolves.toBeUndefined();
    expect(h.v2).toHaveBeenCalledWith('private edit', 'v2-secret', 'conversation', 1);
    expect(h.patch).toHaveBeenCalledWith('/api/dms/message', { encryptedPayload: 'encrypted-v2' }, expect.anything());
  });

  it('sends with a V2 key and no account sync key, warning when local cache writes fail', async () => {
    h.key.mockResolvedValue({ secret: 'v2-secret', keyVersion: 1 });
    h.v2.mockResolvedValue('encrypted-v2');
    h.manifest.mockResolvedValue({ devices: [] });
    h.post.mockResolvedValue({ data: { id: 'sent-message', created_at: 1, reactions: [] } });
    h.saveMessage.mockRejectedValue(new Error('message cache unavailable'));
    h.saveConversation.mockRejectedValue(new Error('conversation cache unavailable'));
    let current = {
      ...state(), loading: false, error: null, localCacheWarning: null as { conversationId: string; message: string } | null,
    };
    const set = (update: unknown) => {
      current = { ...current, ...(typeof update === 'function' ? update(current) : update) };
    };
    const operations = createDMOperationsSlice(set as DMSet, (() => current) as unknown as DMGet);

    await expect(operations.sendMessage('bob', 'private')).resolves.toBeUndefined();

    expect(h.post).toHaveBeenCalledOnce();
    expect(h.saveMessage).toHaveBeenCalledOnce();
    expect(h.saveConversation).toHaveBeenCalledOnce();
    expect(current.messagesByConversation.conversation).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'sent-message', text: 'private' })]));
    expect(current.localCacheWarning).toEqual({ conversationId: 'conversation', message: expect.stringContaining('Message sent') });
    expect(current.loading).toBe(false);
  });
});
