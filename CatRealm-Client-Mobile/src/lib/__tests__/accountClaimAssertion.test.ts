import { validateAccountClaimAssertion } from '../accountClaimAssertion';

const audience = 'https://realm.example';

function assertion(overrides: Record<string, unknown> = {}) {
  const payload = { type: 'realm_assertion', purpose: 'account_claim', aud: audience,
    iat: Math.floor(Date.now() / 1000), ...overrides };
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
}

test('accepts a fresh account-claim assertion for the requested Realm', () => {
  expect(() => validateAccountClaimAssertion(assertion(), audience)).not.toThrow();
});

test.each([
  [assertion({ purpose: undefined }), 'did not issue an account-claim assertion'],
  [assertion({ aud: 'https://other.example' }), 'different Realm address'],
  [assertion({ type: 'central' }), 'invalid Realm assertion'],
  ['not-a-jwt', 'invalid Realm assertion'],
])('rejects an assertion the Realm cannot accept', (token, message) => {
  expect(() => validateAccountClaimAssertion(token, audience)).toThrow(message);
});
