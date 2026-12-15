// "Start listening" requests from the home screen widget and the "Dictate"
// app shortcut (both open voiceinbox://capture). The link is caught at the top
// of the app, outside the app lock, and kept here until the home screen is
// open and can start the microphone. A request older than 5 minutes is dropped
// (for example, if the unlock was cancelled and the app reopened much later).

const MAX_AGE_MS = 5 * 60_000;
let pendingAt: number | null = null;
const listeners = new Set<() => void>();

/** True for voiceinbox://capture, with or without a trailing slash or query. */
export function isCaptureUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /^voiceinbox:\/\/\/?capture\/?(?:[?#].*)?$/i.test(url.trim());
}

export function requestListen(now = Date.now()) {
  pendingAt = now;
  for (const l of listeners) l();
}

/** Takes the waiting request, if any. Returns true at most once per request. */
export function takeListen(now = Date.now()): boolean {
  const at = pendingAt;
  pendingAt = null;
  return at !== null && now - at <= MAX_AGE_MS;
}

export function onListenRequest(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
