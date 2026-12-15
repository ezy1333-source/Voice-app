import * as LocalAuthentication from 'expo-local-authentication';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { config } from './config';
import { useTheme } from './theme';

// Fingerprint, face unlock or the phone's PIN when the app opens, and again
// after 5 minutes away. A phone with no screen lock can't use the app at all.

export function LockGate({ children }: { children: ReactNode }) {
  const c = useTheme();
  const [state, setState] = useState<'checking' | 'locked' | 'open' | 'no-lock'>('checking');
  const leftAt = useRef<number | null>(null);
  const prompting = useRef(false);

  const unlock = useCallback(async () => {
    if (prompting.current) return;
    prompting.current = true;
    try {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      if (level === LocalAuthentication.SecurityLevel.NONE) {
        setState('no-lock');
        return;
      }
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock Voice Inbox', cancelLabel: 'Cancel', disableDeviceFallback: false });
      setState(r.success ? 'open' : 'locked');
    } finally {
      prompting.current = false;
    }
  }, []);

  useEffect(() => {
    void unlock();
    const sub = AppState.addEventListener('change', s => {
      if (s === 'background') leftAt.current = Date.now();
      if (s === 'active' && leftAt.current && Date.now() - leftAt.current >= config.relockMinutes * 60_000) {
        setState('locked');
        void unlock();
      }
      if (s === 'active') leftAt.current = null;
    });
    return () => sub.remove();
  }, [unlock]);

  if (state === 'open') return <>{children}</>;
  return (
    <View style={[s.wrap, { backgroundColor: c.bg }]}>
      <Text style={[s.title, { color: c.ink }]}>Voice Inbox is locked</Text>
      {state === 'no-lock' ? (
        <Text style={[s.body, { color: c.mute }]}>Set a screen lock on this phone (PIN, pattern, fingerprint or face) in Android Settings, then come back. Voice Inbox needs it to protect your list.</Text>
      ) : (
        <>
          <Text style={[s.body, { color: c.mute }]}>Use your fingerprint, face or PIN to open it.</Text>
          <Button label="Unlock" onPress={() => void unlock()} />
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 },
  title: { fontSize: 24, fontWeight: '700' },
  body: { fontSize: 16, textAlign: 'center', lineHeight: 22 },
});
