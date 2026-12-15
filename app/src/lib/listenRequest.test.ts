import { describe, expect, it } from 'vitest';
import { isCaptureUrl, onListenRequest, requestListen, takeListen } from './listenRequest';

describe('widget and shortcut link', () => {
  it('knows the capture link', () => {
    for (const u of ['voiceinbox://capture', 'voiceinbox://capture/', 'voiceinbox:///capture', 'voiceinbox://capture?x=1', 'VoiceInbox://capture'])
      expect(isCaptureUrl(u)).toBe(true);
    for (const u of ['voiceinbox://', 'voiceinbox://settings', 'voiceinbox://capturex', 'https://capture', 'other://capture', null, ''])
      expect(isCaptureUrl(u)).toBe(false);
  });

  it('starts listening once per tap, and tells the home screen', () => {
    let told = 0;
    const off = onListenRequest(() => { told++; });
    requestListen(1000);
    expect(told).toBe(1);
    expect(takeListen(2000)).toBe(true);
    expect(takeListen(2000)).toBe(false);
    off();
    requestListen(3000);
    expect(told).toBe(1);
    takeListen(3000);
  });

  it('drops a request that waited more than 5 minutes', () => {
    requestListen(0);
    expect(takeListen(5 * 60_000 + 1)).toBe(false);
  });
});
