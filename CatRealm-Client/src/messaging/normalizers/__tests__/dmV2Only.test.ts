import { beforeEach, expect, it, vi } from 'vitest';
import { encryptDMV2 } from '../../crypto/dmCrypto';
import { decodeDmMessageText } from '../dmNormalizers';

const loadKey = vi.hoisted(() => vi.fn());
vi.mock('../../crypto/dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: loadKey }));

beforeEach(() => loadKey.mockReset());

it('reads V2 text with a conversation key and no account sync key', async () => {
  const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const encryptedPayload = await encryptDMV2('V2 message', secret, 'conversation-1', 4);
  loadKey.mockResolvedValue(secret);

  await expect(decodeDmMessageText({ encrypted_payload: encryptedPayload }, 'conversation-1')).resolves.toBe('V2 message');
  expect(loadKey).toHaveBeenCalledWith('conversation-1', 4);
});

it('keeps V2 history readable by its old kid after new messages move to a V3 key epoch', async () => {
  const oldSecret = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const v3Secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  const oldPayload = await encryptDMV2('Before the upgrade', oldSecret, 'conversation-1', 1);
  const newPayload = await encryptDMV2('After the upgrade', v3Secret, 'conversation-1', 2);
  loadKey.mockImplementation(async (_conversationId: string, kid: number) => kid === 1 ? oldSecret : v3Secret);

  await expect(decodeDmMessageText({ encrypted_payload: oldPayload }, 'conversation-1')).resolves.toBe('Before the upgrade');
  await expect(decodeDmMessageText({ encrypted_payload: newPayload }, 'conversation-1')).resolves.toBe('After the upgrade');
  expect(loadKey).toHaveBeenCalledWith('conversation-1', 1);
  expect(loadKey).toHaveBeenCalledWith('conversation-1', 2);
});

it('rejects a retired V1 payload before looking up any conversation key', async () => {
  const encryptedPayload = JSON.stringify({ content: 'AA==', iv: 'AAAAAAAAAAAAAAAA', nonce: 1, timestamp: 1 });
  await expect(decodeDmMessageText({ encrypted_payload: encryptedPayload }, 'conversation-1'))
    .rejects.toThrow('Unsupported DM payload version');
  expect(loadKey).not.toHaveBeenCalled();
});

it('continues to show system messages without a conversation key', async () => {
  await expect(decodeDmMessageText({ message_type: 'system', system_text: 'History removed' }, 'conversation-1'))
    .resolves.toBe('History removed');
  expect(loadKey).not.toHaveBeenCalled();
});
