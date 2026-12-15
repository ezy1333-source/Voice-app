import { Redirect } from 'expo-router';

// voiceinbox://capture (home screen widget and "Dictate" shortcut). The
// "start listening" part is handled in _layout.tsx, which catches the link
// even while the app lock is showing; this page just shows the home screen.
export default function Capture() {
  return <Redirect href="/" />;
}
