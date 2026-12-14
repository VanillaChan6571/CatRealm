const mockUpload = jest.fn();
const REALM = 'https://realm.invalid';
const mockAuth = { user: { accountType: 'central' }, token: 'central-token', serverUrl: 'https://central.invalid' };
const mockServers = {
  activeServerId: REALM,
  servers: [{ id: REALM, url: REALM, token: 'realm-token' }],
  byId: (id: string) => id === REALM ? { id: REALM, url: REALM, token: 'realm-token' } : undefined,
};

jest.mock('expo-file-system/legacy', () => ({
  FileSystemUploadType: { MULTIPART: 1 },
  uploadAsync: (...args: unknown[]) => mockUpload(...args),
}));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/stores/serverStore', () => ({ useServerStore: { getState: () => mockServers } }));

import { uploadChatFile } from '../uploadApi';

beforeEach(() => {
  jest.clearAllMocks();
  mockUpload.mockResolvedValue({ status: 200, body: JSON.stringify({ url: '/uploads/photo.png', mime: 'image/png', size: 3 }) });
});

test('preauthorizes the exact Realm channel before uploading bytes', async () => {
  await uploadChatFile('file://photo.png', 'image/png', 'photo.png', 'room/1', REALM);
  expect(mockUpload).toHaveBeenCalledWith(
    `${REALM}/api/uploads/chat?channelId=room%2F1`,
    'file://photo.png',
    expect.objectContaining({
      parameters: { channelId: 'room/1' },
      headers: expect.objectContaining({ Authorization: 'Bearer realm-token' }),
    }),
  );
});

test('Central account uploads require both an explicit Realm URL and channel ID', async () => {
  await expect(uploadChatFile('file://photo.png', 'image/png', 'photo.png', '', REALM)).rejects.toThrow('Channel unavailable');
  await expect(uploadChatFile('file://photo.png', 'image/png', 'photo.png', 'room', null)).rejects.toThrow('Realm unavailable');
  expect(mockUpload).not.toHaveBeenCalled();
});
