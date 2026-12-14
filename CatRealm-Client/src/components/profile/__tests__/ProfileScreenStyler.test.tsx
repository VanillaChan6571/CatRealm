import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProfileScreenStyler } from '../ProfileScreenStyler';

function setup(overrides: Partial<Parameters<typeof ProfileScreenStyler>[0]> = {}) {
  const props = {
    draft: {},
    onChange: vi.fn(),
    resolveImage: (path: string) => `https://central.test${path}`,
    onUploadImage: vi.fn().mockResolvedValue('/uploads/profile-screens/u-1.png'),
    saveBlockedReason: null,
    onSave: vi.fn().mockResolvedValue(undefined),
    onCancel: vi.fn(),
    ...overrides,
  };
  render(<ProfileScreenStyler {...props} />);
  return props;
}

describe('ProfileScreenStyler', () => {
  it('edits the selected screen and the accent', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Screen color #1a1033' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ right: { surface: '#1a1033' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accent #2fa37a' }));
    expect(props.onChange).toHaveBeenLastCalledWith({ accent: '#2fa37a' });
  });

  it('warns about light screen colors', () => {
    setup({ draft: { left: { surface: '#f5f5f5' } } });
    expect(screen.getByText(/hard to read/)).toBeTruthy();
  });

  it('uploads an image into the current screen with the default dim', async () => {
    const props = setup();
    const file = new File(['x'], 'bg.png', { type: 'image/png' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await waitFor(() => expect(props.onChange).toHaveBeenCalledWith({ left: { image: '/uploads/profile-screens/u-1.png', dim: 40 } }));
    expect(props.onUploadImage).toHaveBeenCalledWith(file);
  });

  it('blocks upload and save with the reason', () => {
    setup({ saveBlockedReason: 'Central only.' });
    expect(screen.getByText('Central only.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save style' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
