import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { DMMessage } from '@/types';

const mockDownload = jest.fn();
const mockDecrypt = jest.fn();
const mockManifest = jest.fn();
const mockLoadKey = jest.fn();
const mockDelete = jest.fn();
const mockCanPreview = jest.fn();
const mockPreview = jest.fn();
const mockShare = jest.fn();

jest.mock('@/components', () => {
  const { Text, Pressable } = require('react-native');
  return { Text, Pressable };
});
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: {
  lineSoft: '#555', bgElev2: '#222', text: '#fff', accent: '#0af', danger: '#f00', text3: '#999',
} }) }));
jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://auth.catrealm.app' }));
jest.mock('@/lib/viewportVisibility', () => ({ observeViewInWindow: (_view: unknown, onVisibility: (visible: boolean) => void) => {
  onVisibility(true);
  return () => {};
} }));
jest.mock('@/lib/dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: (...args: unknown[]) => mockLoadKey(...args) }));
jest.mock('@/lib/dmAttachmentCrypto', () => ({
  decryptDmAttachment: (...args: unknown[]) => mockDecrypt(...args),
  decryptDmAttachmentManifest: (...args: unknown[]) => mockManifest(...args),
  DM_ATTACHMENT_METADATA_PROBE_BYTES: 4156,
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(1) }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: (...args: unknown[]) => mockShare(...args) }));
jest.mock('expo-file-system', () => ({
  Paths: { cache: '/cache' },
  File: class {
    static downloadFileAsync(url: string, destination: unknown) { return mockDownload(url, destination); }
    name: string;
    uri: string;
    constructor(_base: string, name: string) { this.name = name; this.uri = `file:///cache/${name}`; }
    canPreview() { return mockCanPreview(); }
    preview() { return mockPreview(); }
    delete() { mockDelete(this.uri); }
  },
}));
jest.mock('@/stores/authStore', () => {
  const { create } = require('zustand');
  const useAuthStore = create(() => ({ user: { id: 'alice' }, token: 'token-a', syncKey: 'sync-a' }));
  return { useAuthStore };
});

import { File } from 'expo-file-system';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { SecureDMAttachments } from '../SecureDMAttachments';

const message = {
  id: 'message-1', conversationId: 'alice-bob', nsfwTags: [],
  attachments: [{
    encrypted: true, attachmentId: 'a'.repeat(32), keyVersion: 2,
    url: '/uploads/dms/cipher.crdme?e=1&s=signed', type: 'application/octet-stream',
  }],
} as unknown as DMMessage;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  mockDownload.mockReset();
  mockDecrypt.mockReset();
  mockManifest.mockReset();
  mockLoadKey.mockReset();
  mockDelete.mockReset();
  mockCanPreview.mockReset();
  mockPreview.mockReset();
  mockShare.mockReset();
  mockLoadKey.mockResolvedValue('conversation-secret');
  mockDownload.mockImplementation(async (_url: string, destination: unknown) => destination);
  mockCanPreview.mockResolvedValue(false);
  useUIStore.getState().closeMediaViewer();
  useAuthStore.setState({ token: 'token-a', syncKey: 'sync-a' });
});

test('visible encrypted image probes a bounded range, then previews inline without opening the OS', async () => {
  const plaintext = new File('/cache', 'open.png');
  mockDecrypt.mockResolvedValue({ file: plaintext, name: 'open.png', mime: 'image/png', size: 4 });
  mockManifest.mockReturnValue({ name: 'open.png', mime: 'image/png', size: 4, chunks: 1 });
  const originalFetch = global.fetch;
  const fetchMock = jest.fn().mockResolvedValue({
    status: 206,
    headers: { get: (name: string) => name === 'Content-Range' ? 'bytes 0-3/100' : name === 'Content-Length' ? '4' : null },
    arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
  });
  global.fetch = fetchMock as typeof fetch;
  try {
    const screen = await render(<SecureDMAttachments message={message} isVisible />);
    await waitFor(() => expect(mockDecrypt).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/uploads/dms/'), expect.objectContaining({
      headers: expect.objectContaining({ Range: 'bytes=0-4155' }),
    }));
    expect(screen.getByText('Share decrypted copy')).toBeTruthy();
    expect(mockPreview).not.toHaveBeenCalled();
    expect(useUIStore.getState().mediaViewerOpen).toBe(false);
    await screen.unmount();
    expect(mockDelete).toHaveBeenCalledWith(plaintext.uri);
  } finally { global.fetch = originalFetch; }
});

test('visible encrypted WebM probes metadata but waits for a tap before downloading', async () => {
  mockManifest.mockReturnValue({ name: 'clip.webm', mime: 'video/webm', size: 500, chunks: 1 });
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({
    status: 206,
    headers: { get: (name: string) => name === 'Content-Range' ? 'bytes 0-3/100' : name === 'Content-Length' ? '4' : null },
    arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
  }) as typeof fetch;
  try {
    const screen = await render(<SecureDMAttachments message={message} isVisible />);
    await waitFor(() => expect(mockManifest).toHaveBeenCalledTimes(1));
    expect(mockDownload).not.toHaveBeenCalled();
    await screen.unmount();
  } finally { global.fetch = originalFetch; }
});

test('covered attachments do not probe or decrypt automatically', async () => {
  const covered = { ...message, nsfwTags: ['Spoiler'] } as DMMessage;
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();
  global.fetch = fetchMock as typeof fetch;
  try {
    const screen = await render(<SecureDMAttachments message={covered} isVisible />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    await screen.unmount();
  } finally { global.fetch = originalFetch; }
});

test('auto image preview rejects oversized ciphertext from the range total', async () => {
  mockManifest.mockReturnValue({ name: 'open.png', mime: 'image/png', size: 4, chunks: 1 });
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({
    status: 206,
    headers: { get: (name: string) => name === 'Content-Range' ? 'bytes 0-3/52428800' : name === 'Content-Length' ? '4' : null },
    arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
  }) as typeof fetch;
  try {
    const screen = await render(<SecureDMAttachments message={message} isVisible />);
    await waitFor(() => expect(mockManifest).toHaveBeenCalledTimes(1));
    expect(mockDownload).not.toHaveBeenCalled();
    await screen.unmount();
  } finally { global.fetch = originalFetch; }
});

test('range-ignoring response is aborted before its body is read', async () => {
  const originalFetch = global.fetch;
  const arrayBuffer = jest.fn();
  const fetchMock = jest.fn().mockResolvedValue({ status: 200, headers: { get: () => null }, arrayBuffer });
  global.fetch = fetchMock as typeof fetch;
  try {
    const screen = await render(<SecureDMAttachments message={message} isVisible />);
    await waitFor(() => expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true));
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    await screen.unmount();
  } finally { global.fetch = originalFetch; }
});

test('unmount during decryption deletes plaintext created after the card closed', async () => {
  const pending = deferred<{ file: File; name: string; mime: string; size: number }>();
  mockDecrypt.mockReturnValue(pending.promise);
  const screen = await render(<SecureDMAttachments message={message} />);
  await act(async () => { fireEvent.press(screen.getByText('Decrypt and open')); });
  await waitFor(() => expect(mockDecrypt).toHaveBeenCalledTimes(1));
  await screen.unmount();
  const plaintext = new File('/cache', 'open.png');
  await act(async () => pending.resolve({ file: plaintext, name: 'open.png', mime: 'image/png', size: 4 }));
  expect(mockDelete).toHaveBeenCalledWith(plaintext.uri);
  expect(mockPreview).not.toHaveBeenCalled();
});

test('same-account session replacement deletes an opened file and removes sharing', async () => {
  const plaintext = new File('/cache', 'open.png');
  mockDecrypt.mockResolvedValue({ file: plaintext, name: 'open.png', mime: 'image/png', size: 4 });
  const screen = await render(<SecureDMAttachments message={message} />);
  await act(async () => { fireEvent.press(screen.getByText('Decrypt and open')); });
  await waitFor(() => expect(screen.getByText('Share decrypted copy')).toBeTruthy());
  await act(async () => useAuthStore.setState({ token: 'token-b', syncKey: 'sync-b' }));
  await waitFor(() => expect(screen.queryByText('Share decrypted copy')).toBeNull());
  expect(mockDelete).toHaveBeenCalledWith(plaintext.uri);
  expect(mockShare).not.toHaveBeenCalled();
});
