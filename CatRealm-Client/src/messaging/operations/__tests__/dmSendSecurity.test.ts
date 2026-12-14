import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  post: vi.fn(), patch: vi.fn(), key: vi.fn(), manifest: vi.fn(), v2: vi.fn(), preview: vi.fn(),
  encryptAttachment: vi.fn(), saveMessage: vi.fn(), saveConversation: vi.fn(),
}));
vi.mock('../../../lib/authApi', () => ({ authApi: { post: h.post, patch: h.patch } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: { getState: () => ({
  user: { id: 'alice', username: 'alice' }, token: 'fixture-token', syncKey: null, serverUrl: null,
}) } }));
vi.mock('../../persistence/dmStorage', () => ({ saveMessage: h.saveMessage, saveConversation: h.saveConversation }));
vi.mock('../../crypto/dmKeyStore', () => ({ getConversationSecretForSend: h.key, fetchDMKeyManifest: h.manifest,
  activeDMSuite: (manifest: { activeSuite?: string }) => manifest.activeSuite ?? 'v2' }));
vi.mock('../../crypto/dmCrypto', () => ({ encryptDMV2: h.v2 }));
vi.mock('../../crypto/dmAttachmentCrypto', () => ({ encryptDmAttachment: h.encryptAttachment }));
vi.mock('../../crypto/notificationPreviewCrypto', () => ({ encryptNotificationPreviewForDevice: h.preview }));
vi.mock('../../dm/dmHelpers', () => ({ getAuthHeader: () => ({}) }));
vi.mock('../../../lib/deviceIdentity', () => ({ getLocalDeviceId: () => 'alice-current' }));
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
  const holder = (id: string, userId: string, versions: number[], supportsAttachments: boolean) => ({
    id, userId, dmTrustState: 'trusted', dmPublicKey: 'public-key',
    hasWrappedKeyVersions: versions, dmAttachmentE2eeV1: supportsAttachments,
  });
  const setupAttachmentSend = (devices: ReturnType<typeof holder>[], activeKeyVersion = 2) => {
    h.key.mockResolvedValue({ secret: 'v3-secret', keyVersion: 2 });
    h.v2.mockResolvedValue('encrypted-with-v3-key');
    h.manifest.mockResolvedValue({ activeSuite: 'v3', activeKeyVersion,
      attachmentEncryptionV1Enabled: true, devices });
    h.encryptAttachment.mockResolvedValue({
      file: new File(['ciphertext'], 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.crdme', { type: 'application/octet-stream' }),
      attachmentId: 'a'.repeat(32),
    });
    h.post.mockResolvedValue({ data: { id: 'sent-message', created_at: 1, reactions: [] } });
  };
  it('waits for secure setup without encrypting or uploading a new message/attachment', async () => {
    const set = vi.fn(); const operations = createDMOperationsSlice(set, state as unknown as DMGet);
    await expect(operations.sendMessage('bob', 'private', new File(['private'], 'file.txt'))).rejects.toThrow('approved V3-ready devices');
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

  it('omits X25519-only notification previews for V3 messages', async () => {
    h.key.mockResolvedValue({ secret: 'v3-secret', keyVersion: 2 });
    h.v2.mockResolvedValue('encrypted-with-v3-key');
    h.manifest.mockResolvedValue({ activeSuite: 'v3', devices: [{
      id: 'bob-phone', userId: 'bob', dmTrustState: 'trusted', pushCapable: true, notificationPublicKey: 'classical-key',
    }] });
    h.post.mockResolvedValue({ data: { id: 'sent-message', created_at: 1, reactions: [] } });
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    await operations.sendMessage('bob', 'private');
    expect(h.v2).toHaveBeenCalledWith('private', 'v3-secret', 'conversation', 2);
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.post.mock.calls[0][1]).toEqual(expect.objectContaining({ notificationPreviewEnvelopes: [] }));
  });

  it('sends an encrypted file when other active key holders lack attachment support', async () => {
    setupAttachmentSend([
      holder('alice-current', 'alice', [2], true),
      holder('alice-old', 'alice', [2], false),
      holder('bob-current', 'bob', [2], true),
      holder('bob-old', 'bob', [2], false),
    ]);
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    await operations.sendMessage('bob', '', new File(['png'], 'photo.png', { type: 'image/png' }));
    expect(h.encryptAttachment).toHaveBeenCalledOnce();
    expect(h.post).toHaveBeenCalledOnce();
    const body = h.post.mock.calls[0][1] as FormData;
    expect(body.get('attachmentEncryptionVersion')).toBe('1');
    expect(body.get('attachmentIds')).toBe(JSON.stringify(['a'.repeat(32)]));
  });

  it('rejects a file if the recipient has no updated active key holder', async () => {
    setupAttachmentSend([
      holder('alice-current', 'alice', [2], true),
      holder('bob-current', 'bob', [2], false),
    ]);
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    await expect(operations.sendMessage('bob', '', new File(['png'], 'photo.png', { type: 'image/png' })))
      .rejects.toThrow('other participant needs an updated trusted device');
    expect(h.encryptAttachment).not.toHaveBeenCalled();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('rejects a file if the sending device lacks attachment support', async () => {
    setupAttachmentSend([
      holder('alice-current', 'alice', [2], false),
      holder('alice-other', 'alice', [2], true),
      holder('bob-current', 'bob', [2], true),
    ]);
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    await expect(operations.sendMessage('bob', '', new File(['png'], 'photo.png', { type: 'image/png' })))
      .rejects.toThrow('This device needs a CatRealm update');
    expect(h.encryptAttachment).not.toHaveBeenCalled();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('requires both participants and the sending device to hold the active key', async () => {
    const file = new File(['png'], 'photo.png', { type: 'image/png' });
    const operations = createDMOperationsSlice(vi.fn(), state as unknown as DMGet);
    setupAttachmentSend([holder('alice-current', 'alice', [2], true), holder('bob-stale', 'bob', [1], true)]);
    await expect(operations.sendMessage('bob', '', file)).rejects.toThrow('Both participants and this device need the active DM key');
    setupAttachmentSend([holder('alice-old', 'alice', [2], true), holder('bob-current', 'bob', [2], true)]);
    await expect(operations.sendMessage('bob', '', file)).rejects.toThrow('Both participants and this device need the active DM key');
    expect(h.encryptAttachment).not.toHaveBeenCalled();
    expect(h.post).not.toHaveBeenCalled();
  });
});
