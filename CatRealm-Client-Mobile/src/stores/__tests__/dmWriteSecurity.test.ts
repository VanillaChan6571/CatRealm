const mockApi = { get: jest.fn(), post: jest.fn(), patch: jest.fn() };
const mockKeyForSend = jest.fn();
const mockEncryptV2 = jest.fn();
const mockDecodePayload = jest.fn();
const mockManifest = jest.fn(async (..._args: unknown[]): Promise<{
  devices: unknown[]; activeSuite?: string; activeKeyVersion?: number | null; attachmentEncryptionV1Enabled?: boolean;
}> => ({ devices: [] }));
const mockPreview = jest.fn();
const mockDeviceId = jest.fn();
const mockEncryptAttachment = jest.fn();
let mockCurrent = true;
const mockSession = { user: { id: 'alice' }, syncKey: null as string | null, isCurrent: () => mockCurrent };

jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => mockApi }));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: mockSession.user, syncKey: mockSession.syncKey }) } }));
jest.mock('@/stores/presenceStore', () => ({ usePresenceStore: { getState: () => ({ upsertCentral: jest.fn() }) } }));
jest.mock('@/utils/dmCrypto', () => ({ encryptDMV2: (...args: unknown[]) => mockEncryptV2(...args), getDMPayloadVersion: jest.fn() }));
jest.mock('@/lib/dmKeyStore', () => ({
  getConversationSecretForSend: (...args: unknown[]) => mockKeyForSend(...args),
  fetchDMKeyManifest: (...args: unknown[]) => mockManifest(...args),
  getLocalConversationSecret: jest.fn(),
  loadConversationSecretForCurrentDevice: jest.fn(),
  scheduleTrustedDeviceKeySync: jest.fn(),
}));
jest.mock('@/lib/notificationPreviewCrypto', () => ({ encryptNotificationPreviewForDevice: (...args: unknown[]) => mockPreview(...args) }));
jest.mock('@/lib/dmContext', () => ({ dmContextPreviewText: (text: string) => text }));
jest.mock('@/lib/decodeDMPayload', () => ({ decodeDMPayload: (...args: unknown[]) => mockDecodePayload(...args), createDMKeyBatchLoader: jest.fn() }));
jest.mock('@/lib/debugLog', () => ({ debugLog: jest.fn() }));
jest.mock('@/lib/formData', () => ({ appendFormDataFile: jest.fn() }));
jest.mock('@/lib/dmAttachmentCrypto', () => ({ encryptDmAttachment: (...args: unknown[]) => mockEncryptAttachment(...args) }));
jest.mock('@/lib/deviceIdentity', () => ({ getLocalDeviceId: (...args: unknown[]) => mockDeviceId(...args) }));
jest.mock('@/lib/safetyMetadata', () => ({ buildSafetyMessageMetadata: () => ({}) }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => mockSession }));
jest.mock('@/lib/dmRequests', () => ({ canSendDM: () => true }));
jest.mock('@/stores/notificationStore', () => ({ useNotificationStore: { getState: () => ({ hydrateDmPreviews: jest.fn() }) } }));
jest.mock('../blockedUsersStore', () => ({ useBlockedUsersStore: { getState: () => ({ isBlocked: () => false }) } }));

import { useDMStore } from '../dmStore';

const conversation = { id: 'alice-bob', otherUserId: 'bob', conversationKind: 'direct', otherUsername: 'Bob', lastMessageAt: 0, unreadCount: 0 };
const serverMessage = { id: 'message-1', conversation_id: 'alice-bob', sender_id: 'alice', recipient_id: 'bob', encrypted_payload: 'v2-wire-payload', created_at: 1 };

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.syncKey = null;
  mockCurrent = true;
  mockDecodePayload.mockResolvedValue('sent text');
  mockApi.get.mockResolvedValue({ data: [conversation] });
  mockApi.post.mockResolvedValue({ data: serverMessage });
  mockApi.patch.mockResolvedValue({ data: {} });
  mockEncryptV2.mockResolvedValue('v2-wire-payload');
  mockDeviceId.mockResolvedValue('alice-device');
  mockEncryptAttachment.mockResolvedValue({
    file: { uri: 'file://encrypted', name: 'a'.repeat(32) + '.crdme', delete: jest.fn() },
    attachmentId: 'a'.repeat(32),
  });
  mockManifest.mockResolvedValue({ devices: [] });
  useDMStore.setState({ ...useDMStore.getInitialState(), conversations: [conversation] as never });
});

describe('opening encrypted message history', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('publishes the first page only after its automatic decryption retry settles', async () => {
    mockApi.get.mockResolvedValue({ data: { conversationId: conversation.id, messages: [serverMessage] } });
    mockDecodePayload.mockRejectedValueOnce(new Error('Wrapped key not available yet')).mockResolvedValue('decrypted text');

    const opening = useDMStore.getState().fetchMessages(conversation.id);
    await jest.advanceTimersByTimeAsync(1199);
    expect(mockDecodePayload).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().loading[conversation.id]).toBe(true);
    expect(useDMStore.getState().latestPageStatus[conversation.id]).toBeUndefined();
    expect(useDMStore.getState().messages[conversation.id]).toBeUndefined();

    await jest.advanceTimersByTimeAsync(1);
    await opening;
    expect(mockDecodePayload).toHaveBeenCalledTimes(2);
    expect(useDMStore.getState().latestPageStatus[conversation.id]).toBe('ready');
    expect(useDMStore.getState().messages[conversation.id]).toEqual([
      expect.objectContaining({ text: 'decrypted text', systemType: null }),
    ]);
  });

  test('exposes a failed first request and accepts an empty page on retry', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValue({ data: { conversationId: conversation.id, messages: [] } });

    await useDMStore.getState().fetchMessages(conversation.id);
    expect(useDMStore.getState().latestPageStatus[conversation.id]).toBe('error');

    await useDMStore.getState().fetchMessages(conversation.id);
    expect(useDMStore.getState().latestPageStatus[conversation.id]).toBe('ready');
    expect(useDMStore.getState().messages[conversation.id]).toEqual([]);

    useDMStore.getState().releaseMessages(conversation.id);
    expect(useDMStore.getState().latestPageStatus[conversation.id]).toBeUndefined();
  });
});

test('pending first contact does not encrypt or upload a legacy message', async () => {
  mockKeyForSend.mockResolvedValue(null);
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).rejects.toThrow('approved, updated devices');
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [{ uri: 'file://note.txt', name: 'note.txt', mime: 'text/plain' }])).rejects.toThrow('approved, updated devices');
  expect(mockEncryptV2).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('a ready V2 conversation sends without an account sync key', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).resolves.toBe(true);
  expect(mockEncryptV2).toHaveBeenCalledWith('hello', 'conversation-secret', 'alice-bob', 1);
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/bob/send', expect.objectContaining({ encryptedPayload: 'v2-wire-payload' }));
});

test('after V3 activation new sends use kid 2 and omit classical plaintext notification previews', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ activeSuite: 'v3', devices: [
    { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', pushCapable: true, notificationPublicKey: 'classical-key' },
  ] });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'new V3 text')).resolves.toBe(true);
  expect(mockEncryptV2).toHaveBeenCalledWith('new V3 text', 'new-v3-secret', 'alice-bob', 2);
  expect(mockPreview).not.toHaveBeenCalled();
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/bob/send', expect.objectContaining({ notificationPreviewEnvelopes: [] }));
});

const encryptedFile = { uri: 'file://photo.png', name: 'photo.png', mime: 'image/png' };
const attachmentManifest = {
  activeSuite: 'v3', activeKeyVersion: 2, attachmentEncryptionV1Enabled: true,
  devices: [
    { id: 'alice-device', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: true },
    { id: 'bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: true },
    { id: 'old-bob-device', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [1], dmAttachmentE2eeV1: false },
  ],
};

test('V3 file send ignores an outdated trusted device that does not hold the active key', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue(attachmentManifest);
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile])).resolves.toBe(true);
  expect(mockEncryptAttachment).toHaveBeenCalledWith(encryptedFile, 'new-v3-secret', 'alice-bob', 2);
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/bob/send', expect.any(FormData),
    { headers: { 'Content-Type': 'multipart/form-data' } });
});

test('V3 file send allows older active key holders when both participants have a capable device', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ ...attachmentManifest, devices: [
    ...attachmentManifest.devices,
    { id: 'old-alice-active', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: false },
    { id: 'old-bob-active', userId: 'bob', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: false },
  ] });
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile])).resolves.toBe(true);
  expect(mockEncryptAttachment).toHaveBeenCalledWith(encryptedFile, 'new-v3-secret', 'alice-bob', 2);
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/bob/send', expect.any(FormData),
    { headers: { 'Content-Type': 'multipart/form-data' } });
});

test('V3 file send waits when the recipient has no capable active key holder', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ ...attachmentManifest, devices: attachmentManifest.devices.map((device) =>
    device.id === 'bob-device' ? { ...device, dmAttachmentE2eeV1: false } : device) });
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile]))
    .rejects.toThrow('The other participant needs an updated trusted device');
  expect(mockEncryptAttachment).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('V3 file send waits when the current sender device is not capable', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ ...attachmentManifest, devices: [
    ...attachmentManifest.devices.map((device) =>
      device.id === 'alice-device' ? { ...device, dmAttachmentE2eeV1: false } : device),
    { id: 'other-alice-active', userId: 'alice', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: true },
  ] });
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile]))
    .rejects.toThrow('This device needs an update');
  expect(mockEncryptAttachment).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test.each([
  ['the other participant has no active holder', attachmentManifest.devices.filter((device) => device.id !== 'bob-device')],
  ['the sending device has no active key envelope', attachmentManifest.devices.map((device) =>
    device.id === 'alice-device' ? { ...device, hasWrappedKeyVersions: [1] } : device)],
  ['the sending device is untrusted', attachmentManifest.devices.map((device) =>
    device.id === 'alice-device' ? { ...device, dmTrustState: 'untrusted' } : device)],
  ['an active key holder is outside both participants', [
    ...attachmentManifest.devices,
    { id: 'charlie-device', userId: 'charlie', dmTrustState: 'trusted', dmPublicKey: 'key', hasWrappedKeyVersions: [2], dmAttachmentE2eeV1: true },
  ]],
])('V3 file send fails closed when %s', async (_description, devices) => {
  mockKeyForSend.mockResolvedValue({ secret: 'new-v3-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ ...attachmentManifest, devices });
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile]))
    .rejects.toThrow('Both participants and this device need the active DM key');
  expect(mockEncryptAttachment).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('V3 file send rejects a manifest for a different active key version', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'stale-secret', keyVersion: 2 });
  mockManifest.mockResolvedValue({ ...attachmentManifest, activeKeyVersion: 3 });
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [encryptedFile]))
    .rejects.toThrow('DM key changed');
  expect(mockEncryptAttachment).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('the composer receives the server error when a send is rejected', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  mockApi.post.mockRejectedValue({ response: { status: 403, data: { error: 'Device approval is required.' } } });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).rejects.toThrow('Device approval is required.');
});

test('a local decode failure after Central accepts a send cannot prompt a duplicate retry', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  mockDecodePayload.mockRejectedValueOnce(new Error('Local decode failed'));
  const refetch = jest.fn(async () => {});
  useDMStore.setState({ fetchMessages: refetch });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).resolves.toBe(true);
  expect(mockApi.post).toHaveBeenCalledTimes(1);
  expect(refetch).toHaveBeenCalledWith('alice-bob');
});

test('account switch after HTTP acceptance does not label the message unsent', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  mockApi.post.mockImplementation(async () => { mockCurrent = false; return { data: serverMessage }; });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).resolves.toBe(true);
  expect(mockDecodePayload).not.toHaveBeenCalled();
});

test('a network failure after upload starts reports delivery as uncertain', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  mockApi.post.mockRejectedValue(new Error('Network Error'));
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).rejects.toThrow('Delivery could not be confirmed');
});

test('edits require V2 and expose server rejection without changing local text', async () => {
  useDMStore.setState({ messages: { 'alice-bob': [{ id: 'message-1', conversationId: 'alice-bob', text: 'original' }] } as never });
  mockKeyForSend.mockResolvedValueOnce(null);
  await expect(useDMStore.getState().editMessage('message-1', 'edited')).rejects.toThrow('approved device');
  expect(mockApi.patch).not.toHaveBeenCalled();
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  mockApi.patch.mockRejectedValue({ response: { status: 409, data: { error: 'Conversation key changed.' } } });
  await expect(useDMStore.getState().editMessage('message-1', 'edited')).rejects.toThrow('Conversation key changed.');
  expect(useDMStore.getState().messages['alice-bob'][0].text).toBe('original');
});

test('a V2 edit succeeds without an account sync key', async () => {
  useDMStore.setState({ messages: { 'alice-bob': [{ id: 'message-1', conversationId: 'alice-bob', text: 'original' }] } as never });
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  await useDMStore.getState().editMessage('message-1', 'edited');
  expect(mockEncryptV2).toHaveBeenCalledWith('edited', 'conversation-secret', 'alice-bob', 1);
  expect(mockApi.patch).toHaveBeenCalledWith('/api/dms/message-1', { encryptedPayload: 'v2-wire-payload' });
  expect(useDMStore.getState().messages['alice-bob'][0].text).toBe('edited');
});

test('old upgrade text is replaced and V1 deletion counts come from system data', async () => {
  await useDMStore.getState().appendServerMessage({
    id: 'upgrade', conversation_id: 'alice-bob', sender_id: 'alice', recipient_id: 'bob',
    message_type: 'system', system_type: 'dm_e2ee_upgraded',
    system_text: 'Earlier messages remain in the legacy format.', created_at: 1,
  });
  await useDMStore.getState().appendServerMessage({
    id: 'upgrade-v3', conversation_id: 'alice-bob', sender_id: 'alice', recipient_id: 'bob',
    message_type: 'system', system_type: 'dm_e2ee_v3_upgraded', created_at: 2,
  });
  await useDMStore.getState().appendServerMessage({
    id: 'migration', conversation_id: 'alice-bob', sender_id: 'alice', recipient_id: 'bob',
    message_type: 'system', system_type: 'dm_v1_history_deleted',
    system_data: { deletedCount: 3 }, system_text: 'stale fallback', created_at: 3,
  });
  expect(useDMStore.getState().messages['alice-bob'].map((message) => message.text)).toEqual([
    'This DM began using V2 end-to-end encryption.',
    'This DM began using V3 hybrid end-to-end encryption.',
    '3 older V1 messages were deleted during the V2 encryption migration.',
  ]);
});
