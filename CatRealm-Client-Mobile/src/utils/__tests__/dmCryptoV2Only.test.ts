import { getDMPayloadVersion, verifyDMV2Payload } from '../dmCrypto';

test('recognizes only the V2 DM text envelope', () => {
  const v2 = JSON.stringify({
    v: 2,
    alg: 'aes-256-gcm',
    kid: 1,
    iv: 'AAAAAAAAAAAAAAAA',
    ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA==',
    createdAt: 1,
  });
  const legacy = JSON.stringify({ content: 'AAAAAAAAAAAAAAAAAAAAAA==', iv: 'AAAAAAAAAAAAAAAA', nonce: 1, timestamp: 1 });
  expect(verifyDMV2Payload(v2)).toBe(true);
  expect(getDMPayloadVersion(v2)).toBe(2);
  expect(getDMPayloadVersion(legacy)).toBeNull();
  expect(getDMPayloadVersion('{"v":2,"kid":1}')).toBeNull();
});
