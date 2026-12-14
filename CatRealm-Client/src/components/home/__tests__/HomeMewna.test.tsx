import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { HomeMewna } from '../HomeMewna';
import { useSettingsStore } from '../../../stores/settingsStore';

const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 500, width: right - left, height: 500, x: left, y: 0, toJSON: () => ({}) });

// A scroll area of `areaWidth` whose content ends at `contentRight`.
function Harness({ areaWidth, contentRight }: { areaWidth: number; contentRight: number }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div>
      <HomeMewna scrollRef={ref} layoutKey="friends" />
      <div
        ref={(el) => {
          ref.current = el;
          if (el) el.getBoundingClientRect = () => rect(0, areaWidth) as DOMRect;
        }}
      >
        <div ref={(el) => { if (el) el.getBoundingClientRect = () => rect(0, contentRight) as DOMRect; }} />
      </div>
    </div>
  );
}

async function settle() {
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}

describe('HomeMewna', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    useSettingsStore.setState({ showHomeMewna: true });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('stands in the empty column when it is wide enough', async () => {
    render(<Harness areaWidth={1700} contentRight={1150} />);
    await settle();
    expect(screen.getByRole('button', { name: /Mewna/ })).toBeTruthy();
  });

  it('hides when the free column is too narrow, or when turned off', async () => {
    render(<Harness areaWidth={1300} contentRight={1150} />);
    await settle();
    expect(screen.queryByRole('button', { name: /Mewna/ })).toBeNull();
    cleanup();

    useSettingsStore.setState({ showHomeMewna: false });
    render(<Harness areaWidth={1700} contentRight={1150} />);
    await settle();
    expect(screen.queryByRole('button', { name: /Mewna/ })).toBeNull();
  });

  it('changes pose when clicked in December', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 13, 15));
    render(<Harness areaWidth={1700} contentRight={1150} />);
    await settle();
    const img = () => screen.getByRole('button', { name: /Mewna/ }).querySelector('img')!.getAttribute('src');
    const first = img();
    expect(first).toMatch(/mewna-winter-/);
    fireEvent.click(screen.getByRole('button', { name: /Mewna/ }));
    expect(img()).not.toBe(first);
    vi.useRealTimers();
  });
});
