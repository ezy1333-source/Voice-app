import { useColorScheme } from 'react-native';

// Same look as the Voice Inbox page: white ground, black ink, steel panel,
// alarm red for the record button and anything overdue.
const light = { bg: '#ffffff', panel: '#d5dbe0', paper: '#ffffff', ink: '#0b0d0f', mute: '#4a535c', line: '#c9d0d6', red: '#d81f14', ok: '#1d6b3a', onInk: '#ffffff' };
const dark = { bg: '#14171a', panel: '#23292e', paper: '#1b1f23', ink: '#eef1f3', mute: '#9ba6af', line: '#353c43', red: '#ff4b3e', ok: '#5fd08a', onInk: '#14171a' };
export type Palette = typeof light;

export function useTheme(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}
