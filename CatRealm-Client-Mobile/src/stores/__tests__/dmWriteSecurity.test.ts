const mockApi = { get: jest.fn(), post: jest.fn(), patch: jest.fn() };
const mockKeyForSend = jest.fn();
const mockEncryptV2 = jest.fn();
const mockDecodePayload = jest.fn();
let mockCurrent = true;
const mockSession = { user: { id: 'alice' }, syncKey: null as string | null, isCurrent: () => mockCurrent };

jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => mockApi }));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: mockSession.user, syncKey: mockSession.syncKey }) } }));
jest.mock('@/stores/presenceStore', () => ({ usePresenceStore: { getState: () => ({ upsertCentral: jest.fn() }) } }));
jest.mock('@/utils/dmCrypto', () => ({ encryptDMV2: (...args: unknown[]) => mockEncryptV2(...args), getDMPayloadVersion: jest.fn() }));
jest.mock('@/lib/dmKeyStore', () => ({
  getConversationSecretForSend: (...args: unknown[]) => mockKeyForSend(...args),
  fetchDMKeyManifest: jest.fn(async () => ({ devices: [] })),
  getLocalConversationSecret: jest.fn(),
  loadConversationSecretForCurrentDevice: jest.fn(),
  scheduleTrustedDeviceKeySync: jest.fn(),
}));
jest.mock('@/lib/notificationPreviewCrypto', () => ({ encryptNotificationPreviewForDevice: jest.fn() }));
jest.mock('@/lib/dmContext', () => ({ dmContextPreviewText: (text: string) => text }));
jest.mock('@/lib/decodeDMPayload', () => ({ decodeDMPayload: (...args: unknown[]) => mockDecodePayload(...args), createDMKeyBatchLoader: jest.fn() }));
jest.mock('@/lib/debugLog', () => ({ debugLog: jest.fn() }));
jest.mock('@/lib/formData', () => ({ appendFormDataFile: jest.fn() }));
jest.mock('@/lib/dmAttachmentCrypto', () => ({ encryptDmAttachment: jest.fn() }));
jest.mock('@/lib/safetyMetadata', () => ({ buildSafetyMessageMetadata: () => ({}) }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => mockSession }));
jest.mock('@/lib/dmRequests', () => ({ canSendDM: () => true }));
jest.mock('@/lib/dmMessageCache', () => ({ mergeDMMessagePage: jest.fn() }));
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
  useDMStore.setState({ ...useDMStore.getInitialState(), conversations: [conversation] as never });
});

test('pending first contact does not encrypt or upload a legacy message', async () => {
  mockKeyForSend.mockResolvedValue(null);
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).rejects.toThrow('approved device');
  await expect(useDMStore.getState().sendMessage('alice-bob', '', [{ uri: 'file://note.txt', name: 'note.txt', mime: 'text/plain' }])).rejects.toThrow('approved device');
  expect(mockEncryptV2).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('a ready V2 conversation sends without an account sync key', async () => {
  mockKeyForSend.mockResolvedValue({ secret: 'conversation-secret', keyVersion: 1 });
  await expect(useDMStore.getState().sendMessage('alice-bob', 'hello')).resolves.toBe(true);
  expect(mockEncryptV2).toHaveBeenCalledWith('hello', 'conversation-secret', 'alice-bob', 1);
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/bob/send', expect.objectContaining({ encryptedPayload: 'v2-wire-payload' }));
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
    id: 'migration', conversation_id: 'alice-bob', sender_id: 'alice', recipient_id: 'bob',
    message_type: 'system', system_type: 'dm_v1_history_deleted',
    system_data: { deletedCount: 3 }, system_text: 'stale fallback', created_at: 2,
  });
  expect(useDMStore.getState().messages['alice-bob'].map((message) => message.text)).toEqual([
    'This DM began using V2 end-to-end encryption.',
    '3 older V1 messages were deleted during the V2 encryption migration.',
  ]);
});
