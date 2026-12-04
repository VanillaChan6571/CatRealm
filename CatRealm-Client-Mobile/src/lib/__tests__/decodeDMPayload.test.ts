import { createDMKeyBatchLoader, decodeDMPayload } from '../decodeDMPayload';
import { loadConversationSecretForCurrentDevice } from '../dmKeyStore';
import { decryptDMV2 } from '@/utils/dmCrypto';

jest.mock('../dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: jest.fn() }));
jest.mock('@/utils/dmCrypto', () => ({
  getDMPayloadVersion: (payload: string) => { try { return JSON.parse(payload).v === 2 ? 2 : null; } catch { return null; } },
  decryptDMV2: jest.fn(async () => 'current text'),
}));
const loadKey = jest.mocked(loadConversationSecretForCurrentDevice);
beforeEach(() => { jest.clearAllMocks(); loadKey.mockResolvedValue('test-conversation-secret'); });

test('loads the requested conversation key even when the account sync key is absent', async () => {
  const payload = JSON.stringify({ v: 2, kid: 3 });
  await expect(decodeDMPayload(payload, 'conversation')).resolves.toBe('current text');
  expect(loadKey).toHaveBeenCalledWith('conversation', 3);
  expect(decryptDMV2).toHaveBeenCalledWith(payload, 'test-conversation-secret', 'conversation');
});

test('does not fall back to legacy decryption when the conversation key is unavailable', async () => {
  loadKey.mockResolvedValue(null);
  await expect(decodeDMPayload('{"v":2,"kid":1}', 'conversation')).rejects.toThrow('No v2 DM key');
  expect(decryptDMV2).not.toHaveBeenCalled();
});

test('propagates a temporary key retrieval failure without declaring key loss', async () => {
  const failure = new Error('Temporary network failure');
  loadKey.mockRejectedValue(failure);
  await expect(decodeDMPayload('{"v":2,"kid":1}', 'conversation')).rejects.toBe(failure);
});

test('a page of encrypted messages makes one missing-key request', async () => {
  loadKey.mockResolvedValue(null);
  const loadOnce = createDMKeyBatchLoader();
  for (let index = 0; index < 50; index += 1) {
    await expect(decodeDMPayload('{"v":2,"kid":1}', 'conversation', loadOnce)).rejects.toThrow('No v2 DM key');
  }
  expect(loadKey).toHaveBeenCalledTimes(1);
});

test('a rate-limited key lookup is not repeated for every message in the page', async () => {
  const failure = { response: { status: 429 } };
  loadKey.mockRejectedValue(failure);
  const loadOnce = createDMKeyBatchLoader();
  for (let index = 0; index < 50; index += 1) {
    await expect(decodeDMPayload('{"v":2,"kid":1}', 'conversation', loadOnce)).rejects.toBe(failure);
  }
  expect(loadKey).toHaveBeenCalledTimes(1);
});

test('rejects legacy and malformed DM payloads without requesting a conversation key', async () => {
  await expect(decodeDMPayload('{"content":"legacy"}', 'conversation')).rejects.toThrow('Unsupported DM payload version');
  await expect(decodeDMPayload('not-json', 'conversation')).rejects.toThrow('Unsupported DM payload version');
  expect(loadKey).not.toHaveBeenCalled();
  expect(decryptDMV2).not.toHaveBeenCalled();
});
