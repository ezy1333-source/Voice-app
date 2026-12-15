// Adds a "Dictate" app shortcut: long-press the Voice Inbox icon, tap Dictate,
// and the app opens at voiceinbox://capture, which starts listening.
// This is a static Android shortcut (res/xml/shortcuts.xml + a meta-data entry
// on the main activity). Written as a config plugin so android/ is never edited by hand.
const fs = require('fs');
const path = require('path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withStringsXml } = require('expo/config-plugins');

const URL = 'voiceinbox://capture';

function shortcutsXml(pkg) {
  return `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <shortcut
    android:shortcutId="dictate"
    android:enabled="true"
    android:icon="@mipmap/ic_launcher"
    android:shortcutShortLabel="@string/shortcut_dictate_short"
    android:shortcutLongLabel="@string/shortcut_dictate_long">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${URL}"
      android:targetPackage="${pkg}"
      android:targetClass="${pkg}.MainActivity" />
  </shortcut>
</shortcuts>
`;
}

const withDictateShortcut = config => {
  const pkg = config.android && config.android.package;
  if (!pkg) throw new Error('withDictateShortcut: android.package is required');

  config = withStringsXml(config, c => {
    c.modResults = AndroidConfig.Strings.setStringItem(
      [
        { $: { name: 'shortcut_dictate_short', translatable: 'false' }, _: 'Dictate' },
        { $: { name: 'shortcut_dictate_long', translatable: 'false' }, _: 'Dictate a task' },
      ],
      c.modResults,
    );
    return c;
  });

  config = withAndroidManifest(config, c => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults);
    activity['meta-data'] = (activity['meta-data'] || []).filter(m => m.$['android:name'] !== 'android.app.shortcuts');
    activity['meta-data'].push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' } });
    return c;
  });

  config = withDangerousMod(config, [
    'android',
    async c => {
      const dir = path.join(c.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'shortcuts.xml'), shortcutsXml(pkg));
      return c;
    },
  ]);

  return config;
};

module.exports = withDictateShortcut;
module.exports.shortcutsXml = shortcutsXml;
