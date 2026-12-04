import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { formatSystemMessageText } from '../../../lib/systemMessageText';
import { DMEncryptionInfoModal } from '../DMInfoModals';

afterEach(cleanup);

it('explains retired V1 text and the remaining legacy attachment limit', () => {
  render(<DMEncryptionInfoModal open onClose={() => {}} retentionDays={365} encryptionState="synced" />);

  expect(screen.getByText('New messages use end-to-end encryption')).toBeTruthy();
  expect(screen.getByText(/Messages sent after V2 activation are encrypted/)).toBeTruthy();
  expect(screen.getByText(/Older V1 DM text was deleted/)).toBeTruthy();
  expect(screen.getByText(/Legacy attachment files may still be readable by Central/)).toBeTruthy();
});

it('shows that secure setup is pending instead of claiming current encryption', () => {
  render(<DMEncryptionInfoModal open onClose={() => {}} retentionDays={365} encryptionState="pending" />);

  expect(screen.getByText('End-to-end encryption is not active yet')).toBeTruthy();
  expect(screen.getByText(/New sends wait until both participants have a trusted device/)).toBeTruthy();
});

it('describes V2 activation and the separate V1 deletion notice', () => {
  expect(formatSystemMessageText({ messageType: 'system', systemType: 'dm_e2ee_upgraded', fallbackText: 'This DM is now encrypted.' }))
    .toBe('This DM began using V2 end-to-end encryption.');
  expect(formatSystemMessageText({ messageType: 'system', systemType: 'dm_v1_history_deleted', systemData: { deletedCount: 3 } }))
    .toBe('3 older V1 messages were deleted during the V2 encryption migration.');
});
