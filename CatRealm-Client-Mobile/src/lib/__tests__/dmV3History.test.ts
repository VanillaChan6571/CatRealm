import { decodeDMPayload } from '../decodeDMPayload';
import { encryptDMV2 } from '@/utils/dmCrypto';

jest.mock('@/lib/dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: jest.fn() }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(7) }));

test('V2 history remains decryptable by its old kid after the DM advances to V3', async () => {
  const conversationId = 'alice-bob';
  const activeManifest = { activeSuite: 'v3', activeKeyVersion: 2 };
  const oldSecret = Buffer.alloc(32, 1).toString('base64');
  const newSecret = Buffer.alloc(32, 2).toString('base64');
  const oldPayload = await encryptDMV2('old V2 message', oldSecret, conversationId, 1);
  const newPayload = await encryptDMV2('new V3 message', newSecret, conversationId, activeManifest.activeKeyVersion);
  const loadSecret = jest.fn(async (_conversationId: string, kid: number) => kid === 1 ? oldSecret : kid === 2 ? newSecret : null);

  await expect(decodeDMPayload(oldPayload, conversationId, loadSecret)).resolves.toBe('old V2 message');
  await expect(decodeDMPayload(newPayload, conversationId, loadSecret)).resolves.toBe('new V3 message');
  expect(loadSecret.mock.calls.map((call) => call[1])).toEqual([1, 2]);
});
