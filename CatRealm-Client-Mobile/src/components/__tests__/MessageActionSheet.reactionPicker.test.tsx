import { useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Animated } from 'react-native';
import { MessageActionSheet } from '../MessageActionSheet';

let mockDesktopLike = false;

jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(async () => null) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/theme', () => ({ useTheme: () => ({
  colors: {
    accent: '#8844ee', accentRim: '#aa77ff', text: '#ffffff', text3: '#999999',
    bgElev1: '#222222', bgElev2: '#333333', line: '#444444', lineSoft: '#555555', danger: '#ff4444',
  },
  radius: { sm: 6 },
}) }));
jest.mock('@/hooks/useDeviceLayout', () => ({ useDeviceLayout: () => ({ isDesktopLike: mockDesktopLike }) }));
jest.mock('@/lib/translation/useAutoTranslation', () => ({ useMessageTranslationAction: () => null }));
jest.mock('@/lib/expressionPermissions', () => ({ filterExpressionLookup: () => null }));
jest.mock('@/lib/expressionCache', () => ({ getOrigin: (url: string) => url, normalizeExprName: (name: string) => name }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('../CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../Pressable', () => ({ Pressable: require('react-native').Pressable }));
jest.mock('../Text', () => ({ Text: require('react-native').Text }));
jest.mock('../ExpressionPicker', () => ({
  ExpressionPicker: ({ open, onSelect }: { open: boolean; onSelect: (token: string) => void }) => {
    const React = require('react');
    const { Pressable: NativePressable, Text: NativeText } = require('react-native');
    return open ? React.createElement(NativePressable, { testID: 'reaction-picker', onPress: () => onSelect('👍') }, React.createElement(NativeText, null, 'Pick')) : null;
  },
}));
jest.mock('../Sheet', () => ({
  Sheet: ({ open, onClosed, children, maxHeightFraction }: { open: boolean; onClosed?: () => void; children: React.ReactNode; maxHeightFraction?: number }) => {
    const React = require('react');
    const { Pressable: NativePressable, Text: NativeText, View: NativeView } = require('react-native');
    return React.createElement(NativeView, null,
      open ? children : null,
      React.createElement(NativePressable, { testID: maxHeightFraction === 0.72 ? 'finish-action-sheet-dismissal' : 'finish-other-sheet-dismissal', onPress: onClosed }, React.createElement(NativeText, null, 'Dismissed')),
    );
  },
}));

beforeEach(() => { mockDesktopLike = false; });
afterEach(() => { jest.restoreAllMocks(); });

test('opens the reaction picker only after the phone action sheet finishes closing', async () => {
  jest.spyOn(Animated, 'loop').mockReturnValue({ start: jest.fn(), stop: jest.fn() } as never);
  const onReact = jest.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return <MessageActionSheet open={open} onClose={() => setOpen(false)} onReact={onReact} />;
  }

  const screen = await render(<Harness />);
  await fireEvent.press(screen.getByLabelText('Choose a reaction'));
  expect(screen.queryByTestId('reaction-picker')).toBeNull();

  await fireEvent.press(screen.getByTestId('finish-action-sheet-dismissal'));
  expect(screen.getByTestId('reaction-picker')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('reaction-picker'));
  expect(onReact).toHaveBeenCalledWith('👍');
});

test('waits for the iPad action modal to dismiss before opening the picker', async () => {
  mockDesktopLike = true;
  jest.spyOn(Animated, 'loop').mockReturnValue({ start: jest.fn(), stop: jest.fn() } as never);
  const onReact = jest.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return <MessageActionSheet open={open} onClose={() => setOpen(false)} onReact={onReact} />;
  }

  const screen = await render(<Harness />);
  const onDismiss = screen.getByTestId('message-action-modal').props.onDismiss as () => void;
  await fireEvent.press(screen.getByLabelText('Choose a reaction'));
  expect(screen.queryByTestId('reaction-picker')).toBeNull();

  await act(async () => { onDismiss(); });
  expect(screen.getByTestId('reaction-picker')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('reaction-picker'));
  expect(onReact).toHaveBeenCalledWith('👍');
});

test('waits for the phone action sheet to close before editing the selected message', async () => {
  jest.spyOn(Animated, 'loop').mockReturnValue({ start: jest.fn(), stop: jest.fn() } as never);
  const onEdit = jest.fn();
  function Harness() {
    const [message, setMessage] = useState<{ id: string; text: string } | null>({ id: 'message-1', text: 'Original text' });
    return <MessageActionSheet
      open={Boolean(message)}
      onClose={() => setMessage(null)}
      canEdit
      initialEditText={message?.text ?? ''}
      onEdit={(nextText) => { if (message) onEdit(message.id, nextText); }}
    />;
  }

  const screen = await render(<Harness />);
  await fireEvent.press(screen.getByText('chat.editMessage'));
  expect(screen.queryByPlaceholderText('chat.editMessagePlaceholder')).toBeNull();

  await fireEvent.press(screen.getByTestId('finish-action-sheet-dismissal'));
  await fireEvent.changeText(screen.getByPlaceholderText('chat.editMessagePlaceholder'), 'Updated text');
  await fireEvent.press(screen.getByText('common.save'));
  expect(onEdit).toHaveBeenCalledWith('message-1', 'Updated text');
});

test('waits for the iPad action modal to dismiss before opening edit', async () => {
  mockDesktopLike = true;
  jest.spyOn(Animated, 'loop').mockReturnValue({ start: jest.fn(), stop: jest.fn() } as never);
  const onEdit = jest.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return <MessageActionSheet open={open} onClose={() => setOpen(false)} canEdit initialEditText="Original text" onEdit={onEdit} />;
  }

  const screen = await render(<Harness />);
  const onDismiss = screen.getByTestId('message-action-modal').props.onDismiss as () => void;
  await fireEvent.press(screen.getByText('chat.editMessage'));
  expect(screen.queryByPlaceholderText('chat.editMessagePlaceholder')).toBeNull();

  await act(async () => { onDismiss(); });
  expect(screen.getByPlaceholderText('chat.editMessagePlaceholder')).toBeTruthy();
});
