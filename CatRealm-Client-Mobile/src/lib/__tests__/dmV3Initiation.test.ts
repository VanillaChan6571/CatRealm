import { canInitiateDMV3 } from '../dmV3Initiation';
import eas from '../../../eas.json';

const originalFlag = process.env.EXPO_PUBLIC_DM_V3_INITIATE;

afterEach(() => {
  jest.restoreAllMocks();
  if (originalFlag === undefined) delete process.env.EXPO_PUBLIC_DM_V3_INITIATE;
  else process.env.EXPO_PUBLIC_DM_V3_INITIATE = originalFlag;
});

test('an unflagged production build cannot initiate V3', () => {
  jest.replaceProperty(globalThis as typeof globalThis & { __DEV__: boolean }, '__DEV__', false);
  delete process.env.EXPO_PUBLIC_DM_V3_INITIATE;
  expect(canInitiateDMV3()).toBe(false);
});

test('a V3-enabled release build can initiate V3', () => {
  jest.replaceProperty(globalThis as typeof globalThis & { __DEV__: boolean }, '__DEV__', false);
  process.env.EXPO_PUBLIC_DM_V3_INITIATE = '1';
  expect(canInitiateDMV3()).toBe(true);
});

test('the stable production EAS profile enables V3', () => {
  expect(eas.build.production.env.EXPO_PUBLIC_DM_V3_INITIATE).toBe('1');
});

test('a local development build can initiate V3', () => {
  jest.replaceProperty(globalThis as typeof globalThis & { __DEV__: boolean }, '__DEV__', true);
  delete process.env.EXPO_PUBLIC_DM_V3_INITIATE;
  expect(canInitiateDMV3()).toBe(true);
});
