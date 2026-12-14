import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BadgeShowcaseOverlay } from '../BadgeShowcaseOverlay';

const showcase = { label: 'Staff', description: 'CatRealm staff', imageSrc: '/badges/CatRealmStaff.png', backgroundSrc: null };

afterEach(() => vi.useRealTimers());

describe('BadgeShowcaseOverlay', () => {
  it('closes on Escape after its animation without letting the key reach views underneath', () => {
    vi.useFakeTimers();
    const onClosed = vi.fn();
    const underneath = vi.fn();
    window.addEventListener('keydown', underneath);

    render(<BadgeShowcaseOverlay showcase={showcase} onClosed={onClosed} />);
    expect(screen.getByRole('dialog', { name: 'Staff badge preview' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(underneath).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(250); });
    expect(onClosed).toHaveBeenCalledTimes(1);

    window.removeEventListener('keydown', underneath);
  });

  it('closes once from the close button', () => {
    vi.useFakeTimers();
    const onClosed = vi.fn();
    render(<BadgeShowcaseOverlay showcase={showcase} onClosed={onClosed} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close badge preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close badge preview' }));
    act(() => { vi.advanceTimersByTime(250); });
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
