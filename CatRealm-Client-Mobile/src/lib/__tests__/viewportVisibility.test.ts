import { Dimensions, type View } from 'react-native';
import { observeViewInWindow } from '../viewportVisibility';

test('measures the attachment itself as it enters and leaves the screen', () => {
  jest.useFakeTimers();
  const dimensions = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 320, height: 600 } as ReturnType<typeof Dimensions.get>);
  let y = 700;
  const view = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(20, y, 200, 100) } as unknown as View;
  const visible: boolean[] = [];
  try {
    const stop = observeViewInWindow(() => view, (value) => visible.push(value));
    expect(visible).toEqual([false]);
    y = 550;
    jest.advanceTimersByTime(300);
    expect(visible).toEqual([false, true]);
    stop();
    y = 700;
    jest.advanceTimersByTime(300);
    expect(visible).toEqual([false, true]);
  } finally {
    dimensions.mockRestore();
    jest.useRealTimers();
  }
});
