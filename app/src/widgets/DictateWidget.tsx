import { Box, Column, Text } from '@expo/ui/jetpack-compose';
import { background, cornerRadius, fillMaxSize, openURL, paddingAll } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget } from 'expo-widgets';

// Home screen widget: one big red button. Tapping it opens the app at
// voiceinbox://capture, which starts listening (after the app lock, if due).
// It shows no tasks or other private text, so nothing private sits on the home screen.
//
// Code inside a 'widget' component runs in a separate, limited runtime: only
// Expo UI components and modifiers, no hooks, no app state, no outside values.
// On Android, `openURL` is the supported way to open a link from a tap
// (see @expo/ui/jetpack-compose/modifiers/widgets).

type Props = Record<string, never>;

const DictateWidget = (_props: Props) => {
  'widget';
  return (
    <Box
      contentAlignment="center"
      modifiers={[fillMaxSize(), cornerRadius(24), background('#C62828'), paddingAll(8), openURL('voiceinbox://capture')]}>
      <Column horizontalAlignment="center">
        <Text color="#FFFFFF" style={{ fontSize: 28 }}>🎙</Text>
        <Text color="#FFFFFF" style={{ fontSize: 16, fontWeight: 'bold' }}>Dictate</Text>
      </Column>
    </Box>
  );
};

export default createWidget('DictateWidget', DictateWidget, {});
