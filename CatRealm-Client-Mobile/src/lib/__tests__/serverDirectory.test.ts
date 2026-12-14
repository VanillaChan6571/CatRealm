import { acceptInvite, parseInviteCode } from '../serverDirectory';

const mockCentralGet = jest.fn();

jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => ({ get: (...args: unknown[]) => mockCentralGet(...args) }) }));

test.each([
  ['https://catrealm.app/invite/AbC123', 'AbC123'],
  ['catrealm.app/invite/cozy_realm-01?ref=x', 'cozy_realm-01'],
  ['AbC123', 'AbC123'],
  ['realm.example.com', null],
  ['https://realm.example.com', null],
  ['localhost:3000', null],
  ['ab', null],
])('%s → %s', (input, expected) => {
  expect(parseInviteCode(input)).toBe(expected);
});

test('a preview URL goes straight to the Realm join without consuming the invite on Central', async () => {
  expect(await acceptInvite('CODE1', ' https://realm.invalid/ ')).toBe('https://realm.invalid/');
  expect(mockCentralGet).not.toHaveBeenCalled();
});

test('a bare invite code resolves its Realm URL through read-only Central lookup', async () => {
  mockCentralGet.mockResolvedValueOnce({ data: { serverUrl: 'https://realm.invalid', code: 'CODE1' } });
  expect(await acceptInvite('CODE1')).toBe('https://realm.invalid');
  expect(mockCentralGet).toHaveBeenCalledWith('/api/invites/CODE1');
});
