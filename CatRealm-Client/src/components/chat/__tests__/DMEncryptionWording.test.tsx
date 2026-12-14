import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { formatSystemMessageText } from '../../../lib/systemMessageText';
import { DMEncryptionInfoModal } from '../DMInfoModals';
import { DMConversationHeader } from '../DMConversationHeader';

afterEach(cleanup);

function renderHeader(encryptionState: 'pending' | 'synced' | 'locked', encryptionSuite: 'v2' | 'v3' | null,
  deviceTrusted = true, encryptionError: string | null = null) {
  return render(<DMConversationHeader
    avatarUrl="/avatar.png" avatarAlt="Friend" displayName="Friend" username="friend"
    statusLabel="Online" statusDotClassName="bg-green-400"
    onBackMobile={() => {}} onOpenProfile={() => {}}
    onShowEncryptionInfo={() => {}} onShowRetentionSettings={() => {}}
    encryptionState={encryptionState} encryptionSuite={encryptionSuite} deviceTrusted={deviceTrusted}
    encryptionError={encryptionError}
  />);
}

it('shows V3 on the header only for the active V3 suite', () => {
  renderHeader('synced', 'v3');
  expect(screen.getByText('E2EE - V3')).toBeTruthy();
  expect(screen.getByTitle(/New DM messages use V3 hybrid/)).toBeTruthy();

  cleanup();
  renderHeader('synced', 'v2');
  expect(screen.getByText('E2EE')).toBeTruthy();
  expect(screen.queryByText('E2EE - V3')).toBeNull();
});

it('keeps the V3 header warning when this device is locked or untrusted', () => {
  renderHeader('locked', 'v3');
  expect(screen.getByText('E2EE - V3').closest('button')?.className).toContain('text-red-400');

  cleanup();
  renderHeader('synced', 'v3', false);
  expect(screen.getByText('E2EE - V3').closest('button')?.className).toContain('text-red-400');
});

it('shows a verification error instead of a stale V3 badge', () => {
  renderHeader('synced', 'v3', true, 'The DM encryption version moved backward.');
  expect(screen.queryByText('E2EE - V3')).toBeNull();
  expect(screen.getByText('E2EE error').closest('button')?.className).toContain('text-red-400');
  expect(screen.getByTitle(/The DM encryption version moved backward/)).toBeTruthy();
});

it('does not label an unverified suite as V2 in the encryption details', () => {
  render(<DMEncryptionInfoModal open onClose={() => {}} retentionDays={365}
    encryptionError="The DM encryption version moved backward." />);
  expect(screen.getByRole('alert').textContent).toContain('The DM encryption version moved backward.');
  expect(screen.queryByText('V2 Message Encryption')).toBeNull();
});

it('explains retired V1 text and the remaining legacy attachment limit', () => {
  render(<DMEncryptionInfoModal open onClose={() => {}} retentionDays={365} encryptionState="synced" />);

  expect(screen.getByText('New messages use V2 end-to-end encryption')).toBeTruthy();
  expect(screen.getByText(/Only devices holding the V2 conversation key can decrypt them/)).toBeTruthy();
  expect(screen.getByText(/Older V1 DM text was deleted/)).toBeTruthy();
  expect(screen.getByText(/Legacy attachment files may still be readable by Central/)).toBeTruthy();
});

it('shows that secure setup is pending instead of claiming current encryption', () => {
  render(<DMEncryptionInfoModal open onClose={() => {}} retentionDays={365} encryptionState="pending" />);

  expect(screen.getByText('This DM will start with V3 when both users have ready devices')).toBeTruthy();
  expect(screen.getByText(/New sends wait until both participants have a trusted device/)).toBeTruthy();
});

it('describes V2 activation and the separate V1 deletion notice', () => {
  expect(formatSystemMessageText({ messageType: 'system', systemType: 'dm_e2ee_upgraded', fallbackText: 'This DM is now encrypted.' }))
    .toBe('This DM began using V2 end-to-end encryption.');
  expect(formatSystemMessageText({ messageType: 'system', systemType: 'dm_v1_history_deleted', systemData: { deletedCount: 3 } }))
    .toBe('3 older V1 messages were deleted during the V2 encryption migration.');
});
