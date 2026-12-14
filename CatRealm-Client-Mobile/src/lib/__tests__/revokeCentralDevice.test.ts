const mockPost = jest.fn();
const mockVerify = jest.fn();
const mockRegister = jest.fn();
const mockIsCurrent = jest.fn(() => true);

jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => ({ post: mockPost }) }));
jest.mock('@/lib/accountSession', () => ({
  captureAccountSession: () => ({ user: { id: 'alice', accountType: 'central' }, isCurrent: mockIsCurrent }),
}));
jest.mock('@/lib/verifyDeviceForKeySharing', () => ({ verifyCurrentDeviceForKeySharing: () => mockVerify() }));
jest.mock('@/lib/deviceIdentity', () => ({ registerCurrentDevice: (options: unknown) => mockRegister(options) }));

import { revokeCentralDevice } from '../revokeCentralDevice';

beforeEach(() => {
  mockPost.mockReset().mockResolvedValue({ data: { success: true } });
  mockVerify.mockReset().mockResolvedValue({});
  mockRegister.mockReset().mockResolvedValue('current-device');
  mockIsCurrent.mockReset().mockReturnValue(true);
});

test('an untrusted current device steps up before removing a stale device and then forces trust reconciliation', async () => {
  await expect(revokeCentralDevice('old/device', '123456', null)).resolves.toBe(true);

  expect(mockPost).toHaveBeenCalledTimes(2);
  expect(mockPost).toHaveBeenNthCalledWith(1, '/api/security/step-up', { totpCode: '123456' });
  expect(mockPost).toHaveBeenNthCalledWith(2, '/api/devices/old%2Fdevice/revoke', { totpCode: '123456' });
  expect(mockRegister).toHaveBeenCalledWith({ force: true });
  expect(mockPost.mock.invocationCallOrder[0]).toBeLessThan(mockPost.mock.invocationCallOrder[1]);
  expect(mockPost.mock.invocationCallOrder[1]).toBeLessThan(mockRegister.mock.invocationCallOrder[0]);
  expect(mockVerify).not.toHaveBeenCalled();
});

test('an invalid step-up never revokes the old device', async () => {
  mockPost.mockRejectedValueOnce({ response: { data: { error: 'Invalid 2FA code' } } });

  await expect(revokeCentralDevice('old-device', '000000', null)).rejects.toEqual({
    response: { data: { error: 'Invalid 2FA code' } },
  });
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockRegister).not.toHaveBeenCalled();
});

test('account change after step-up stops revocation', async () => {
  mockPost.mockImplementationOnce(async () => {
    mockIsCurrent.mockReturnValue(false);
    return { data: { success: true } };
  });

  await expect(revokeCentralDevice('old-device', '123456', null)).rejects.toThrow('Account changed.');
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockRegister).not.toHaveBeenCalled();
});

test('account change after revocation does not refresh the next account or return a stale device list', async () => {
  mockPost.mockResolvedValueOnce({ data: { success: true } }).mockImplementationOnce(async () => {
    mockIsCurrent.mockReturnValue(false);
    return { data: { success: true } };
  });

  await expect(revokeCentralDevice('old-device', '123456', null)).rejects.toThrow('Account changed.');
  expect(mockPost).toHaveBeenCalledTimes(2);
  expect(mockRegister).not.toHaveBeenCalled();
});

test('account change during forced registration is not reported as a routine refresh failure', async () => {
  mockRegister.mockImplementationOnce(async () => {
    mockIsCurrent.mockReturnValue(false);
    return 'current-device';
  });

  await expect(revokeCentralDevice('old-device', '123456', null)).rejects.toThrow('Account changed.');
  expect(mockPost).toHaveBeenCalledTimes(2);
});

test('an older Central proof requirement does not open a browser or retry removal', async () => {
  mockPost.mockRejectedValueOnce({ response: { data: { proofRequired: true } } });

  await expect(revokeCentralDevice('old-device', '654321', 'current-device'))
    .rejects.toThrow('Central must be updated before this device can be removed with 2FA.');

  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenNthCalledWith(1, '/api/devices/old-device/revoke', {
    totpCode: '654321', actorDeviceId: 'current-device',
  });
  expect(mockVerify).not.toHaveBeenCalled();
  expect(mockRegister).not.toHaveBeenCalled();
});

test('an unrelated revoke error is returned without retrying', async () => {
  mockPost.mockRejectedValueOnce({ response: { data: { error: 'Invalid 2FA code' } } });

  await expect(revokeCentralDevice('old-device', '000000', 'current-device')).rejects.toEqual({
    response: { data: { error: 'Invalid 2FA code' } },
  });
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockVerify).not.toHaveBeenCalled();
  expect(mockRegister).not.toHaveBeenCalled();
});

test('account changes take precedence over a stale proof requirement', async () => {
  mockPost.mockImplementationOnce(async () => {
    mockIsCurrent.mockReturnValue(false);
    throw { response: { data: { proofRequired: true } } };
  });

  await expect(revokeCentralDevice('old-device', '123456', 'current-device')).rejects.toThrow('Account changed.');
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockVerify).not.toHaveBeenCalled();
  expect(mockRegister).not.toHaveBeenCalled();
});

test('a registration failure after revocation reports trust not refreshed without undoing removal', async () => {
  mockRegister.mockRejectedValueOnce(new Error('registration unavailable'));

  await expect(revokeCentralDevice('old-device', '123456', null)).resolves.toBe(false);
  expect(mockPost).toHaveBeenCalledTimes(2);
  expect(mockPost).toHaveBeenNthCalledWith(2, '/api/devices/old-device/revoke', { totpCode: '123456' });
});
