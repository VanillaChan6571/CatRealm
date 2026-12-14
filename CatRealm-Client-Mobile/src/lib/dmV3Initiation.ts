/** Release builds opt into V3 through their EAS build profile. */
export function canInitiateDMV3(): boolean {
  return __DEV__ || process.env.EXPO_PUBLIC_DM_V3_INITIATE === '1';
}
