/** Inspect the assertion before sending it to a Realm; the Realm verifies its signature. */
export function validateAccountClaimAssertion(token: string, audience: string): void {
  let payload: Record<string, unknown> | null = null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) throw new Error('Invalid token');
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) payload = decoded;
  } catch {
    // A malformed assertion is reported below without exposing the token.
  }

  if (payload?.type !== 'realm_assertion') {
    throw new Error('Central returned an invalid Realm assertion. Update Central and try again.');
  }
  if (payload.purpose !== 'account_claim') {
    throw new Error('Central did not issue an account-claim assertion. Update Central and try again.');
  }
  if (payload.aud !== audience) {
    throw new Error('Central issued an assertion for a different Realm address. Reconnect this Realm and check its public URL.');
  }
}
