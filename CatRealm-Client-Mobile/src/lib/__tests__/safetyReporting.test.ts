const mockDownload = jest.fn();
const mockDelete = jest.fn();
const mockDecrypt = jest.fn();
const mockLoadKey = jest.fn();
const mockPost = jest.fn();
const mockAppendFile = jest.fn();
let mockSessionCurrent = true;

jest.mock('expo-file-system', () => ({
  Paths: { cache: '/cache' },
  File: class {
    static downloadFileAsync(url: string, destination: unknown) { return mockDownload(url, destination); }
    name: string;
    uri: string;
    constructor(_base: string, name: string) { this.name = name; this.uri = `file:///cache/${name}`; }
    delete() { mockDelete(this.uri); }
  },
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(1) }));
jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://auth.catrealm.app', authApi: { post: (...args: unknown[]) => mockPost(...args) } }));
jest.mock('@/lib/formData', () => ({ appendFormDataFile: (...args: unknown[]) => mockAppendFile(...args) }));
jest.mock('@/lib/dmAttachmentCrypto', () => ({ decryptDmAttachment: (...args: unknown[]) => mockDecrypt(...args) }));
jest.mock('@/lib/dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: (...args: unknown[]) => mockLoadKey(...args) }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({
  user: { id: 'alice', accountType: 'central' }, isCurrent: () => mockSessionCurrent,
}) }));

import { reportableSafetyArtifacts, submitEncryptedDmAttachmentReport } from '../safetyReporting';

const attachmentId = 'a'.repeat(32);
const attachment = {
  encrypted: true,
  attachmentId,
  keyVersion: 2,
  url: '/uploads/dms/cipher.crdme?e=1&s=signed',
  type: 'application/octet-stream',
  size: 512,
  name: null,
};
const report = {
  scopeKind: 'dm' as const,
  scopeId: 'alice-bob',
  messageId: 'message-1',
  artifactKind: 'image' as const,
  artifactKey: 'attachment:0',
  reason: 'suspected_csam',
  details: '',
  evidence: { selectedMessageText: 'selected message' },
};

beforeEach(() => {
  mockSessionCurrent = true;
  mockDownload.mockReset();
  mockDelete.mockReset();
  mockDecrypt.mockReset();
  mockLoadKey.mockReset();
  mockPost.mockReset();
  mockAppendFile.mockReset();
  mockLoadKey.mockResolvedValue('conversation-secret');
  mockDownload.mockImplementation(async (_url: string, destination: unknown) => destination);
  mockDecrypt.mockResolvedValue({
    file: { uri: 'file:///cache/open.png', name: 'open.png', delete: () => mockDelete('file:///cache/open.png') },
    name: 'original.png', mime: 'image/png', size: 16,
  });
  mockPost.mockResolvedValue({ data: { id: 'report-1' } });
});

test('offers opaque encrypted attachments without trusting their ciphertext MIME as an image', () => {
  const artifacts = reportableSafetyArtifacts('', [attachment, {
    encrypted: true, attachmentId: 'invalid', keyVersion: 2, url: '/uploads/dms/bad.crdme',
  }]);
  expect(artifacts).toHaveLength(1);
  expect(artifacts[0]).toMatchObject({
    key: 'attachment:0', kind: 'image', label: 'Encrypted attachment 1',
    encryptedAttachment: { attachmentId, keyVersion: 2, url: attachment.url },
  });
  expect(artifacts[0].evidence).toMatchObject({ attachmentUrl: '/uploads/dms/cipher.crdme' });
});

test('legacy image and link artifacts keep their existing report keys', () => {
  const artifacts = reportableSafetyArtifacts('See https://example.com/path', [{
    url: '/uploads/dms/plain.png', mime: 'image/png', name: 'plain.png',
  }]);
  expect(artifacts.map(item => item.key)).toEqual(['attachment:0', 'link:https://example.com/path']);
  expect(artifacts[0].encryptedAttachment).toBeUndefined();
});

test('explicit DM disclosure uploads only the selected decrypted image and cleans temporary files', async () => {
  const artifact = reportableSafetyArtifacts('', [attachment])[0];
  await submitEncryptedDmAttachmentReport(artifact, report);

  expect(mockLoadKey).toHaveBeenCalledWith('alice-bob', 2, true);
  expect(mockDownload).toHaveBeenCalledWith(
    'https://auth.catrealm.app/uploads/dms/cipher.crdme?e=1&s=signed', expect.any(Object),
  );
  expect(mockDecrypt).toHaveBeenCalledWith(expect.any(Object), 'conversation-secret', 'alice-bob', attachmentId, 2);
  expect(mockPost).toHaveBeenCalledWith('/api/safety/reports/encrypted-attachment', expect.any(FormData), {
    headers: {
      'Content-Type': 'multipart/form-data',
      'X-CatRealm-Report-Target': expect.any(String),
    },
  });
  const uploadHeaders = mockPost.mock.calls[0][2].headers;
  expect(JSON.parse(uploadHeaders['X-CatRealm-Report-Target'])).toEqual({
    scopeId: 'alice-bob', messageId: 'message-1', artifactKey: 'attachment:0', attachmentId, keyVersion: 2,
  });
  const form = mockPost.mock.calls[0][1] as FormData;
  const submitted = JSON.parse(form.get('report') as string);
  expect(submitted).toMatchObject({
    ...report, attachmentId, keyVersion: 2,
    evidence: { selectedMessageText: 'selected message', attachmentType: 'image/png', attachmentName: 'original.png', attachmentSize: 16 },
  });
  expect(mockAppendFile).toHaveBeenCalledWith(form, 'evidenceFile', {
    uri: 'file:///cache/open.png', name: 'open.png', type: 'image/png',
  });
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/open.png');
  expect(mockDelete).toHaveBeenCalledWith(expect.stringContaining('dm-report-'));
});

test('a decrypted non-image never reaches the reporting endpoint', async () => {
  mockDecrypt.mockResolvedValue({
    file: { uri: 'file:///cache/open.pdf', name: 'open.pdf', delete: () => mockDelete('file:///cache/open.pdf') },
    name: 'original.pdf', mime: 'application/pdf', size: 16,
  });
  const artifact = reportableSafetyArtifacts('', [attachment])[0];
  await expect(submitEncryptedDmAttachmentReport(artifact, report)).rejects.toThrow('not an image');
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/open.pdf');
});

test('a missing DM key prevents any ciphertext download or disclosure', async () => {
  mockLoadKey.mockResolvedValue(null);
  const artifact = reportableSafetyArtifacts('', [attachment])[0];
  await expect(submitEncryptedDmAttachmentReport(artifact, report)).rejects.toThrow('Recover its DM key');
  expect(mockDownload).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

test('an account switch after decryption prevents upload and cleans plaintext', async () => {
  mockDecrypt.mockImplementation(async () => {
    mockSessionCurrent = false;
    return {
      file: { uri: 'file:///cache/open.png', name: 'open.png', delete: () => mockDelete('file:///cache/open.png') },
      name: 'original.png', mime: 'image/png', size: 16,
    };
  });
  const artifact = reportableSafetyArtifacts('', [attachment])[0];
  await expect(submitEncryptedDmAttachmentReport(artifact, report)).rejects.toThrow('Account changed');
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/open.png');
});

test('an account switch while upload completes does not report success to the new account', async () => {
  mockPost.mockImplementation(async () => {
    mockSessionCurrent = false;
    return { data: { id: 'accepted-under-old-account' } };
  });
  const artifact = reportableSafetyArtifacts('', [attachment])[0];
  await expect(submitEncryptedDmAttachmentReport(artifact, report)).rejects.toThrow('Account changed');
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/open.png');
});

test('a report never downloads ciphertext from another origin', async () => {
  const artifact = reportableSafetyArtifacts('', [{ ...attachment, url: 'https://outside.example/file.crdme' }])[0];
  await expect(submitEncryptedDmAttachmentReport(artifact, report)).rejects.toThrow('invalid Central download URL');
  expect(mockLoadKey).not.toHaveBeenCalled();
  expect(mockDownload).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});
