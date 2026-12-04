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
