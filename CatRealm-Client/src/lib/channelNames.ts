/** How the realm will store a channel name: lowercased with dashes unless caps & spaces are kept. */
export function channelNamePreview(name: string, keepCapsAndSpaces: boolean): string {
  const trimmed = name.trim();
  return keepCapsAndSpaces ? trimmed : trimmed.toLowerCase().replace(/\s+/g, '-');
}
