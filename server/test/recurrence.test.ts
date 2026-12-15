import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { capture } from '../src/api/capture.js';
import { handleApi } from '../src/api/handlers.js';
import { completeRepeat, describeRepeat, firstOnOrAfter, isValidRepeat, nextOccurrence, type Repeat } from '../src/shared/recurrence.js';
import { FakeAI, makeDeps, req, signedInDevice } from './helpers.js';

const NY = 'America/New_York';
const S = 'series-abc123';
const rule = (r: Partial<Repeat>): Repeat => ({ every: 'day', tz: NY, seriesId: S, ...r });
// A fixed "now": Wednesday 2026-12-16, noon in New York.
const NOW = DateTime.fromISO('2026-12-16T12:00', { zone: NY }).toJSDate();
const at = (local: string) => DateTime.fromISO(local, { zone: NY }).toUTC().toISO()!;

describe('repeat rules', () => {
  it('the phone and the server use the same file', () => {
    const server = readFileSync(join(process.cwd(), 'src/shared/recurrence.ts'), 'utf8');
    const app = readFileSync(join(process.cwd(), '..', 'app/src/lib/recurrence.ts'), 'utf8');
    expect(app).toBe(server);
  });

  it('daily: next day, same clock time', () => {
    const n = nextOccurrence({ id: 'x', due: '2026-12-16', remindAt: at('2026-12-16T09:00'), remindTz: NY, repeat: rule({}) }, NOW)!;
    expect(n).toEqual({ id: `${S}-r20261217`, due: '2026-12-17', remindAt: at('2026-12-17T09:00'), remindTz: NY });
  });

  it('weekdays: Friday is followed by Monday', () => {
    const fri = DateTime.fromISO('2026-12-18T10:00', { zone: NY }).toJSDate();
    expect(nextOccurrence({ id: 'x', due: '2026-12-18', repeat: rule({ every: 'weekday' }) }, fri)!.due).toBe('2026-12-21');
  });

  it('weekly on chosen days: Tuesday and Thursday', () => {
    const r = rule({ every: 'week', days: [2, 4] });
    expect(nextOccurrence({ id: 'x', due: '2026-12-15', repeat: r }, NOW)!.due).toBe('2026-12-17'); // Thu
    const thu = DateTime.fromISO('2026-12-17T10:00', { zone: NY }).toJSDate();
    expect(nextOccurrence({ id: 'x', due: '2026-12-17', repeat: r }, thu)!.due).toBe('2026-12-22'); // next Tue
  });

  it('monthly on the 31st uses the last day of short months, then goes back to the 31st', () => {
    const r = rule({ every: 'month', monthDay: 31 });
    const jan31 = DateTime.fromISO('2027-01-31T10:00', { zone: NY }).toJSDate();
    expect(nextOccurrence({ id: 'x', due: '2027-01-31', repeat: r }, jan31)!.due).toBe('2027-02-28');
    const feb28 = DateTime.fromISO('2027-02-28T10:00', { zone: NY }).toJSDate();
    expect(nextOccurrence({ id: 'x', due: '2027-02-28', repeat: r }, feb28)!.due).toBe('2027-03-31');
  });

  it('monthly on the 1st', () => {
    expect(nextOccurrence({ id: 'x', due: '2026-12-01', repeat: rule({ every: 'month', monthDay: 1 }) }, NOW)!.due).toBe('2027-01-01');
  });

  it('yearly, including February 29', () => {
    expect(nextOccurrence({ id: 'x', due: '2026-03-03', repeat: rule({ every: 'year', month: 3, monthDay: 3 }) }, NOW)!.due).toBe('2027-03-03');
    const r = rule({ every: 'year', month: 2, monthDay: 29 });
    expect(firstOnOrAfter(r, '2027-01-01')).toBe('2027-02-28');
    expect(firstOnOrAfter(r, '2028-01-01')).toBe('2028-02-29');
  });

  it('keeps 9:00 at 9:00 across the spring daylight saving change', () => {
    const sat = DateTime.fromISO('2027-03-13T10:00', { zone: NY }).toJSDate(); // clocks change Sunday 2027-03-14
    const n = nextOccurrence({ id: 'x', due: '2027-03-13', remindAt: at('2027-03-13T09:00'), remindTz: NY, repeat: rule({}) }, sat)!;
    expect(n.due).toBe('2027-03-14');
    expect(DateTime.fromISO(n.remindAt!).setZone(NY).toFormat('HH:mm')).toBe('09:00');
    expect(n.remindAt).toBe('2027-03-14T13:00:00.000Z'); // 9:00 EDT, not 14:00Z
  });

  it('keeps 9:00 at 9:00 across the autumn change', () => {
    const sat = DateTime.fromISO('2026-10-31T10:00', { zone: NY }).toJSDate(); // clocks change Sunday 2026-11-01
    const n = nextOccurrence({ id: 'x', due: '2026-10-31', remindAt: at('2026-10-31T09:00'), remindTz: NY, repeat: rule({}) }, sat)!;
    expect(n.remindAt).toBe('2026-11-01T14:00:00.000Z'); // 9:00 EST
  });

  it('finishing late does not create tasks in the past', () => {
    // A daily task due last Saturday, finished on Wednesday: next is Thursday.
    expect(nextOccurrence({ id: 'x', due: '2026-12-12', repeat: rule({}) }, NOW)!.due).toBe('2026-12-17');
    // A Monday task finished on Wednesday: next Monday.
    expect(nextOccurrence({ id: 'x', due: '2026-12-14', repeat: rule({ every: 'week', days: [1] }) }, NOW)!.due).toBe('2026-12-21');
  });

  it('finishing early moves on from the due date, not from today', () => {
    expect(nextOccurrence({ id: 'x', due: '2026-12-21', repeat: rule({ every: 'week', days: [1] }) }, NOW)!.due).toBe('2026-12-28');
  });

  it('same series and date always give the same id', () => {
    const t = { id: 'x', due: '2026-12-16', repeat: rule({}) };
    expect(nextOccurrence(t, NOW)!.id).toBe(nextOccurrence({ ...t, id: 'other' }, NOW)!.id);
  });

  it('refuses broken rules', () => {
    expect(isValidRepeat(rule({ every: 'week' }))).toBe(false); // no days
    expect(isValidRepeat(rule({ every: 'month' }))).toBe(false);
    expect(isValidRepeat(rule({ tz: 'Not/AZone' }))).toBe(false);
    expect(isValidRepeat(rule({ every: 'week', days: [0] }))).toBe(false);
    expect(isValidRepeat({ every: 'day', tz: NY })).toBe(false); // no series
    expect(nextOccurrence({ id: 'x', repeat: { every: 'hourly' } as any }, NOW)).toBeNull();
  });

  it('fills in the rule from the first date and describes it plainly', () => {
    expect(completeRepeat({ every: 'week', tz: NY, seriesId: S }, '2026-12-21')).toMatchObject({ days: [1] });
    expect(describeRepeat(rule({ every: 'week', days: [2, 4] }))).toBe('Repeats every Tuesday and Thursday');
    expect(describeRepeat(rule({ every: 'month', monthDay: 1 }))).toBe('Repeats on the 1st of each month');
    expect(describeRepeat(rule({ every: 'weekday' }))).toBe('Repeats every weekday');
  });
});

describe('repeating tasks on the server', () => {
  const op = (o: Record<string, unknown>) => ({ opId: `op-${Math.random().toString(36).slice(2, 12)}`, ...o });

  it('finishing a repeating task from the phone creates the next one with its reminder', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const r = rule({ seriesId: 'task-weekly-01' });
    const today = DateTime.now().setZone(NY).toISODate()!;
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'task-weekly-01', fields: { kind: 'task', text: 'Water plants', due: today, remindAt: at(`${today}T09:00`), remindTz: NY, repeat: r } })] }, { token: dev.accessToken }), deps);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'update', itemId: 'task-weekly-01', fields: { status: 'done' } })] }, { token: dev.accessToken }), deps);
    const tomorrow = DateTime.fromISO(today, { zone: NY }).plus({ days: 1 }).toISODate()!;
    const next = await store.getItem(`task-weekly-01-r${tomorrow.replace(/-/g, '')}`);
    expect(next).toMatchObject({ text: 'Water plants', status: 'open', due: tomorrow, repeat: r });
    expect(DateTime.fromISO(next!.remindAt!).setZone(NY).toFormat('HH:mm')).toBe('09:00');
    expect(next!.doneAt).toBeUndefined();
  });

  it('if the phone already made the next task, the server does not make another', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const r = rule({ seriesId: 'task-daily-002' });
    const today = DateTime.now().setZone(NY).toISODate()!;
    const n = nextOccurrence({ id: 'task-daily-002', due: today, repeat: r })!;
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'task-daily-002', fields: { kind: 'task', text: 'Stretch', due: today, repeat: r } })] }, { token: dev.accessToken }), deps);
    const res = await handleApi('POST', 'items/batch', req('POST', { ops: [
      op({ type: 'update', itemId: 'task-daily-002', fields: { status: 'done' } }),
      op({ type: 'create', itemId: n.id, fields: { kind: 'task', text: 'Stretch', due: n.due, repeat: r } }),
    ] }, { token: dev.accessToken }), deps);
    expect(res.status).toBe(200);
    expect((await store.listItems()).filter(i => i.text === 'Stretch' && i.status === 'open')).toHaveLength(1);
  });

  it('refuses a broken repeat from the phone', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const r = await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'task-bad-0001', fields: { kind: 'task', text: 'x', repeat: { every: 'week', tz: NY, seriesId: 'task-bad-0001' } } })] }, { token: dev.accessToken }), deps);
    expect(r.status).toBe(400);
  });

  it('the AI understands "every Monday at 9" and the first task lands on a Monday', async () => {
    const ai = new FakeAI(() => JSON.stringify({ actions: [{ type: 'create_task', text: 'Call Mom', due: null, remind_at: null, repeat: { every: 'week', days: [1] } }] }));
    const { deps } = makeDeps({ ai });
    const r = await capture(deps, 'dev1', { captureId: 'cap-repeat-001', text: 'remind me every Monday to call Mom', timeZone: NY });
    const t = r.created[0];
    expect(t.repeat).toMatchObject({ every: 'week', days: [1], tz: NY, seriesId: t.id });
    expect(DateTime.fromISO(t.due!, { zone: NY }).weekday).toBe(1);
    expect(ai.calls[0].system).toContain('"every":"week","days":[1]');
  });

  it('the AI understands "every weekday" and "on the 1st of each month"', async () => {
    const ai = new FakeAI(() => JSON.stringify({ actions: [
      { type: 'create_task', text: 'Check email', due: '2026-12-16', remind_at: '2026-12-16T08:30', repeat: { every: 'weekday' } },
      { type: 'create_task', text: 'Pay rent', due: null, repeat: { every: 'month', month_day: 1 } },
    ] }));
    const { deps } = makeDeps({ ai });
    const r = await capture(deps, 'dev1', { captureId: 'cap-repeat-002', text: 'every weekday at 8:30 check email, and pay rent on the 1st of each month', timeZone: NY });
    expect(r.created[0].repeat?.every).toBe('weekday');
    expect(r.created[1].repeat).toMatchObject({ every: 'month', monthDay: 1 });
    expect(r.created[1].due!.endsWith('-01')).toBe(true);
  });

  it('a due date that does not fit the rule moves to the first one that does, reminder time kept', async () => {
    // AI says "every Monday" but gives Tuesday 2026-12-22 at 10:00.
    const ai = new FakeAI(() => JSON.stringify({ actions: [{ type: 'create_task', text: 'Team notes', due: '2026-12-22', remind_at: '2026-12-22T10:00', repeat: { every: 'week', days: [1] } }] }));
    const { deps } = makeDeps({ ai });
    const t = (await capture(deps, 'dev1', { captureId: 'cap-repeat-003', text: 'x', timeZone: NY })).created[0];
    expect(t.due).toBe('2026-12-28');
    expect(DateTime.fromISO(t.remindAt!).setZone(NY).toFormat('yyyy-MM-dd HH:mm')).toBe('2026-12-28 10:00');
  });

  it('finishing a repeating task by voice also creates the next one', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const today = DateTime.now().setZone(NY).toISODate()!;
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'task-voice-0001', fields: { kind: 'task', text: 'Vitamins', due: today, repeat: rule({ seriesId: 'task-voice-0001' }) } })] }, { token: dev.accessToken }), deps);
    (deps.ai as any).provider = new FakeAI(() => JSON.stringify({ actions: [{ type: 'complete_task', id: 'task-voice-0001' }] }));
    await capture(deps, dev.deviceId, { captureId: 'cap-repeat-004', text: 'I took my vitamins', timeZone: NY });
    const open = (await store.listItems()).filter(i => i.text === 'Vitamins' && i.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0].id.startsWith('task-voice-0001-r')).toBe(true);
  });
  it('undo removes the next task, and finishing again brings it back', async () => {
    const { deps, store } = makeDeps();
    const dev = await signedInDevice(store);
    const today = DateTime.now().setZone(NY).toISODate()!;
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'create', itemId: 'task-undo-00001', fields: { kind: 'task', text: 'Walk', due: today, repeat: rule({ seriesId: 'task-undo-00001' }) } })] }, { token: dev.accessToken }), deps);
    await handleApi('POST', 'items/batch', req('POST', { changeSetId: 'cs-undo-000001', ops: [op({ changeSetId: 'cs-undo-000001', type: 'update', itemId: 'task-undo-00001', fields: { status: 'done' } })] }, { token: dev.accessToken }), deps);
    const openWalks = async () => (await store.listItems()).filter(i => i.text === 'Walk' && i.status === 'open');
    expect((await openWalks()).map(i => i.id)).not.toContain('task-undo-00001');
    await handleApi('POST', 'undo', req('POST', { changeSetId: 'cs-undo-000001' }, { token: dev.accessToken }), deps);
    expect((await openWalks()).map(i => i.id)).toEqual(['task-undo-00001']);
    await handleApi('POST', 'items/batch', req('POST', { ops: [op({ type: 'update', itemId: 'task-undo-00001', fields: { status: 'done' } })] }, { token: dev.accessToken }), deps);
    const open = await openWalks();
    expect(open).toHaveLength(1);
    expect(open[0].id.startsWith('task-undo-00001-r')).toBe(true);
  });
});
