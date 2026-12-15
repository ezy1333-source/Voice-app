// Logging that cannot leak content. Only a fixed set of field names is ever
// written, and their values must be short codes, ids or numbers. Email text,
// task text, names and tokens have no field to go in, so they can't be logged.

const ALLOWED_FIELDS = new Set(['event', 'code', 'status', 'itemId', 'deviceId', 'captureId', 'changeSetId', 'count', 'ms', 'model', 'route', 'attempt']);
const SAFE_VALUE = /^[A-Za-z0-9_.:\-]{0,80}$/;

export type LogFields = Partial<Record<'event' | 'code' | 'status' | 'itemId' | 'deviceId' | 'captureId' | 'changeSetId' | 'model' | 'route', string> & Record<'count' | 'ms' | 'attempt', number>>;

export function clean(fields: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && SAFE_VALUE.test(v)) out[k] = v;
    else out[k] = '[redacted]';
  }
  return out;
}

export const log = {
  info: (fields: LogFields) => console.log(JSON.stringify({ level: 'info', ...clean(fields) })),
  warn: (fields: LogFields) => console.warn(JSON.stringify({ level: 'warn', ...clean(fields) })),
  error: (fields: LogFields) => console.error(JSON.stringify({ level: 'error', ...clean(fields) })),
};
