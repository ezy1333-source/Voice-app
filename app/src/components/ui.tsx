import { Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '@/lib/theme';

export function Button({ label, onPress, ghost, small, disabled, style }: { label: string; onPress: () => void; ghost?: boolean; small?: boolean; disabled?: boolean; style?: ViewStyle }) {
  const c = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.btn,
        small && s.small,
        ghost ? { backgroundColor: 'transparent', borderColor: c.line, borderWidth: 1 } : { backgroundColor: c.ink },
        (disabled || pressed) && { opacity: disabled ? 0.45 : 0.8 },
        style,
      ]}>
      <Text style={[s.btnText, small && { fontSize: 14 }, { color: ghost ? c.ink : c.onInk }]}>{label}</Text>
    </Pressable>
  );
}

export type Status = { text: string; kind?: 'ok' | 'warn'; undo?: () => void } | null;

export function StatusLine({ status }: { status: Status }) {
  const c = useTheme();
  if (!status?.text) return <View style={{ minHeight: 20 }} />;
  const color = status.kind === 'warn' ? c.red : status.kind === 'ok' ? c.ok : c.mute;
  return (
    <View accessibilityLiveRegion="polite" style={s.statusRow}>
      <Text style={[s.status, { color }]}>{status.text}</Text>
      {status.undo && (
        <Pressable onPress={status.undo} hitSlop={10}>
          <Text style={[s.status, { color: c.ink, textDecorationLine: 'underline', fontWeight: '600' }]}>Undo</Text>
        </Pressable>
      )}
    </View>
  );
}

// A microphone drawn from plain shapes, so the app needs no icon font.
export function MicGlyph({ color, size = 44 }: { color: string; size?: number }) {
  const k = size / 44;
  return (
    <View style={{ width: size, height: size, alignItems: 'center' }}>
      <View style={{ width: 16 * k, height: 24 * k, borderRadius: 8 * k, backgroundColor: color, marginTop: 2 * k }} />
      <View style={{ position: 'absolute', top: 14 * k, width: 28 * k, height: 18 * k, borderBottomLeftRadius: 14 * k, borderBottomRightRadius: 14 * k, borderWidth: 3 * k, borderTopWidth: 0, borderColor: color }} />
      <View style={{ width: 3 * k, height: 7 * k, backgroundColor: color, marginTop: 6 * k }} />
      <View style={{ width: 16 * k, height: 3 * k, backgroundColor: color, borderRadius: 2 }} />
    </View>
  );
}

const s = StyleSheet.create({
  btn: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 20, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  small: { paddingVertical: 8, paddingHorizontal: 14, minHeight: 36 },
  btnText: { fontSize: 16, fontWeight: '600' },
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, minHeight: 20 },
  status: { fontSize: 14 },
});
