import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RadioWheel } from '../RadioWheel';
import { useRadioStore } from '../../../lib/catRealmRadio';

const play = vi.fn();
const stop = vi.fn();

function renderWheel(onClose = vi.fn()) {
  render(<RadioWheel open onClose={onClose} />);
  // The wheel is 400px square centred at (200, 200).
  const dialog = screen.getByRole('dialog', { name: 'CatRealm Radio stations' });
  const wheel = dialog.firstElementChild as HTMLElement;
  wheel.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
  return { dialog, onClose };
}

describe('RadioWheel', () => {
  beforeEach(() => {
    play.mockClear();
    stop.mockClear();
    useRadioStore.setState({ status: 'playing', stationId: 'cozy', play, stop });
  });
  afterEach(() => cleanup());

  it('marks the station on air and tunes in to another one', () => {
    const { onClose } = renderWheel();
    expect(screen.getByRole('button', { name: /Cozy Vibes/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Winter Vibes/ }));
    expect(play).toHaveBeenCalledWith('winter');
    expect(onClose).toHaveBeenCalled();
  });

  it('picks the slice the pointer aims at, like a game radio wheel', () => {
    const { dialog } = renderWheel();
    // Lower right of the hub is Winter Vibes (slice centred at 30 degrees).
    fireEvent.mouseMove(dialog, { clientX: 320, clientY: 270 });
    expect(screen.getAllByText('Winter Vibes').length).toBeGreaterThan(1); // the hub names it too
    fireEvent.click(dialog, { clientX: 320, clientY: 270 });
    expect(play).toHaveBeenCalledWith('winter');
  });

  it('turns the radio off, and closes on Escape or a click outside', () => {
    const { dialog, onClose } = renderWheel();
    fireEvent.click(screen.getByRole('button', { name: /Radio off/ }));
    expect(stop).toHaveBeenCalled();

    onClose.mockClear();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();

    onClose.mockClear();
    fireEvent.click(dialog, { clientX: 5, clientY: 5 });
    expect(onClose).toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('does not restart the station that is already on air', () => {
    renderWheel();
    fireEvent.click(screen.getByRole('button', { name: /Cozy Vibes/ }));
    expect(play).not.toHaveBeenCalled();
  });
});
