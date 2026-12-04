import { describe, expect, it } from 'vitest';
import {
  decryptDMV2,
  encryptDMV2,
  getDMPayloadVersion,
  verifyDMV2Payload,
} from '../../messaging/crypto/dmCrypto';

describe('dm crypto payload versions', () => {
  it('does not recognize retired v1 payloads as current DM text', () => {
    const payload = JSON.stringify({ content: 'AA==', iv: 'AAAAAAAAAAAAAAAA', nonce: 1, timestamp: 1 });
    expect(getDMPayloadVersion(payload)).toBeNull();
    expect(verifyDMV2Payload(payload)).toBe(false);
  });

  it('round-trips explicit v2 payloads with a conversation secret', async () => {
    const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const payload = await encryptDMV2('real e2ee hello', secret, 'conversation-2', 3);
    expect(getDMPayloadVersion(payload)).toBe(2);
    expect(verifyDMV2Payload(payload)).toBe(true);
    await expect(decryptDMV2(payload, secret, 'conversation-2')).resolves.toBe('real e2ee hello');
  });
});
