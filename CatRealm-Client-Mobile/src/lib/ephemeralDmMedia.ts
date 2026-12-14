import type { File } from 'expo-file-system';
import { useUIStore } from '@/stores/uiStore';

// Decrypted files can be used by both a visible message and the full-screen
// viewer. Delete only when neither still needs the file.
const leases = new Map<string, { file: File; count: number }>();
let viewerUri: string | null = null;

export function retainDmMediaFile(file: File): void {
  const existing = leases.get(file.uri);
  if (existing) existing.count++;
  else leases.set(file.uri, { file, count: 1 });
}

export function releaseDmMediaFile(uri: string): void {
  const lease = leases.get(uri);
  if (!lease) return;
  lease.count--;
  if (lease.count > 0) return;
  leases.delete(uri);
  try { lease.file.delete(); } catch { /* Cache cleanup is best effort. */ }
}

export function retainDmMediaForViewer(file: File): void {
  if (viewerUri === file.uri) return;
  if (viewerUri) releaseDmMediaFile(viewerUri);
  retainDmMediaFile(file);
  viewerUri = file.uri;
}

useUIStore.subscribe((state) => {
  if (!viewerUri) return;
  const stillOpen = state.mediaViewerOpen && state.mediaViewerItems.some((item) => item.decryptedLocal && item.url === viewerUri);
  if (!stillOpen) {
    releaseDmMediaFile(viewerUri);
    viewerUri = null;
  }
});
