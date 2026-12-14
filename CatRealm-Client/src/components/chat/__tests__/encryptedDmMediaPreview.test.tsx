import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DMMessage } from '../../../types';
import { useAuthStore } from '../../../stores/authStore';
import { useUIStore } from '../../../stores/uiStore';
import { DMAttachmentPreview } from '../DMAttachmentPreview';

const { loadSecret, metadata, decrypt } = vi.hoisted(() => ({
  loadSecret: vi.fn(), metadata: vi.fn(), decrypt: vi.fn(),
}));
vi.mock('../../../messaging/crypto/dmKeyStore', () => ({ loadConversationSecretForCurrentDevice: loadSecret }));
vi.mock('../../../messaging/crypto/dmAttachmentCrypto', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../messaging/crypto/dmAttachmentCrypto')>(),
  decryptDmAttachmentMetadataPrefix: metadata,
  decryptDmAttachment: decrypt,
}));

const attachmentId = '1'.repeat(32);
const message = {
  id: 'message-1', conversationId: 'conversation-1', createdAt: Date.now(),
  attachments: [{ encrypted: true, attachmentId, keyVersion: 3, url: '/uploads/dms/file.crdme?sig=1' }],
} as unknown as DMMessage;

let showInViewport: (visible: boolean) => void;
let previousAuth: { user: ReturnType<typeof useAuthStore.getState>['user']; token: string | null };
let previousCreateUrl: typeof URL.createObjectURL;
let previousRevokeUrl: typeof URL.revokeObjectURL;

beforeEach(() => {
  previousAuth = { user: useAuthStore.getState().user, token: useAuthStore.getState().token };
  previousCreateUrl = URL.createObjectURL;
  previousRevokeUrl = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn(() => 'blob:decrypted-image');
  URL.revokeObjectURL = vi.fn();
  act(() => useAuthStore.setState({ user: { id: 'account-1', username: 'test', accountType: 'central', permissions: 0 }, token: 'session-1' }));
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) {
      showInViewport = (visible) => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  });
  loadSecret.mockResolvedValue('secret');
  decrypt.mockResolvedValue({ blob: new Blob(['media'], { type: 'image/png' }), name: 'photo.png', mime: 'image/png', size: 5 });
  vi.stubGlobal('fetch', vi.fn((_url: string, options?: RequestInit) => {
    const isProbe = options?.headers && 'Range' in (options.headers as Record<string, string>);
    return Promise.resolve(new Response(new Uint8Array(isProbe ? 128 : 5), { status: isProbe ? 206 : 200 }));
  }));
});

afterEach(() => {
  cleanup();
  act(() => {
    useUIStore.getState().closeModal();
    useAuthStore.setState(previousAuth);
  });
  URL.createObjectURL = previousCreateUrl;
  URL.revokeObjectURL = previousRevokeUrl;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('encrypted DM previews', () => {
  it('waits until visible and auto-decrypts a small image after a bounded Range probe', async () => {
    metadata.mockResolvedValue({ name: 'photo.png', mime: 'image/png', size: 5, chunks: 1 });
    render(<DMAttachmentPreview message={message} authBase="https://auth.catrealm.app" />);
    expect(fetch).not.toHaveBeenCalled();
    act(() => showInViewport(true));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenNthCalledWith(1, expect.stringContaining('/uploads/dms/'), expect.objectContaining({ headers: { Range: 'bytes=0-4155' } }));
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect((await screen.findByAltText('photo.png')).getAttribute('src')).toBe('blob:decrypted-image');
    act(() => showInViewport(false));
    act(() => showInViewport(true));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not download a WebM until clicked', async () => {
    metadata.mockResolvedValue({ name: 'clip.webm', mime: 'video/webm', size: 5, chunks: 1 });
    decrypt.mockResolvedValue({ blob: new Blob(['media'], { type: 'video/webm' }), name: 'clip.webm', mime: 'video/webm', size: 5 });
    render(<DMAttachmentPreview message={message} authBase="https://auth.catrealm.app" />);
    act(() => showInViewport(true));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(metadata).toHaveBeenCalledTimes(1));
    expect(decrypt).not.toHaveBeenCalled();
    act(() => showInViewport(false));
    act(() => showInViewport(true));
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Decrypt and open' }));
    await waitFor(() => expect(decrypt).toHaveBeenCalledTimes(1));
    expect(useUIStore.getState().activeModal).toBe('mediaViewer');
    expect(useUIStore.getState().modalData).toMatchObject({ type: 'video/webm', name: 'clip.webm' });
  });

  it('does not auto-download images over 8 MiB', async () => {
    metadata.mockResolvedValue({ name: 'large.png', mime: 'image/png', size: 8 * 1024 * 1024 + 1, chunks: 33 });
    render(<DMAttachmentPreview message={message} authBase="https://auth.catrealm.app" />);
    act(() => showInViewport(true));
    await waitFor(() => expect(metadata).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(decrypt).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Decrypt and open' })).toBeTruthy();
  });

  it('aborts an automatic image download when the row leaves view', async () => {
    metadata.mockResolvedValue({ name: 'photo.png', mime: 'image/png', size: 5, chunks: 1 });
    let fullDownloadSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, options?: RequestInit) => {
      if (options?.headers) return Promise.resolve(new Response(new Uint8Array(128), { status: 206 }));
      fullDownloadSignal = options?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        fullDownloadSignal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
      });
    }));
    render(<DMAttachmentPreview message={message} authBase="https://auth.catrealm.app" />);
    act(() => showInViewport(true));
    await waitFor(() => expect(fullDownloadSignal).toBeDefined());
    act(() => showInViewport(false));
    expect(fullDownloadSignal?.aborted).toBe(true);
    expect(decrypt).not.toHaveBeenCalled();
  });
});
