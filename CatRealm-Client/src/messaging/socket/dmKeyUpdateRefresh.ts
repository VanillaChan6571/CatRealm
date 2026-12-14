// The key manifest can change even when message loading fails. Always refresh
// the DM header's encryption state after a socket key update.
export async function reloadActiveDMOnKeyUpdate(
  conversationId: string,
  activeConversationId: () => string | null,
  loadMessages: (conversationId: string) => Promise<unknown>,
  markKeysUpdated: (conversationId: string) => void,
): Promise<void> {
  // Central emits this event after committing the key change. Update the
  // header immediately; a message reload may be slow or never complete.
  markKeysUpdated(conversationId);
  try {
    // An initial locked load may still be running. Wait for it, then load once
    // more with the newly available key if this DM remains open.
    await loadMessages(conversationId);
    if (activeConversationId() === conversationId) await loadMessages(conversationId);
  } finally {
    // A later load can make this device's new key available after the first
    // manifest check, so refresh its locked/synced state once more.
    markKeysUpdated(conversationId);
  }
}
