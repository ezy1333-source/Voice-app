import Constants from 'expo-constants';

// Filled in app.json "extra" when the server is deployed (see SETUP.md).
const extra = (Constants.expoConfig?.extra ?? {}) as { apiBaseUrl?: string; mailBaseUrl?: string; ownerName?: string };

export const config = {
  apiBaseUrl: (extra.apiBaseUrl ?? '').replace(/\/$/, ''),
  mailBaseUrl: (extra.mailBaseUrl ?? '').replace(/\/$/, ''),
  ownerName: extra.ownerName || '',
  /** How long the offline copy can be opened without reaching the server. */
  offlineLimitHours: 72,
  /** Lock again after this long away from the app. */
  relockMinutes: 5,
};

export const isConfigured = () => !!config.apiBaseUrl && !!config.mailBaseUrl;
