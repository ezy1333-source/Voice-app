import { describe, expect, it } from 'vitest';
import { localToUtc } from './dates';
import { applyFields, counts, mergeFromServer, priorities, upcomingReminders, nextRepeat } from './merge';
import type { Item } from './types';

const item = (o: Partial<Item>): Item => ({
  id: 'i1', kind: 'task', text: 't', status: 'open', workspace: 'personal', source: 'manual',
  createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', version: 1, seq: 1, ...o,
});

describe('merging server changes', () => {
  it('keeps a change made on the phone that has not been sent yet', () => {
    const local = new Map([['i1', item({ text: 'mine', pending: true, version: 1 })]]);
    expect(mergeFromServer(local, [item({ text: 'old', version: 1 })], new Set(['i1']))).toHaveLength(0);
  });
  it('takes the newer server version otherwise', () => {
    const local = new Map([['i1', item({ text: 'a', version: 1 })]]);
    expect(mergeFromServer(local, [item({ text: 'b', version: 2 })], new Set())[0].text).toBe('b');
  });
});

describe('editing on the phone', () => {
  it('clears a review and picks a recipient', () => {
    const d = item({ kind: 'draft', review: { reason: 'Which Mike?', fields: ['recipient'] }, draft: { toName: 'Mike', subject: 's', body: 'b', candidates: [{ name: 'Mike B', email: 'b@x.co' }] } });
    const out = applyFields(d, { review: null, draft: { toEmail: 'b@x.co' } }, '2027-01-02T00:00:00Z');
    expect(out.review).toBeUndefined();
    expect(out.draft?.toEmail).toBe('b@x.co');
    expect(out.draft?.candidates).toBeUndefined();
  });
  it('marks done with a time, and reopening clears it', () => {
    const done = applyFields(item({}), { status: 'done' }, '2027-01-02T00:00:00Z');
    expect(done.doneAt).toBe('2027-01-02T00:00:00Z');
    expect(applyFields(done, { status: 'open' }, 'x').doneAt).toBeUndefined();
  });
});

describe('home screen numbers', () => {
  const items = [
    item({ id: 'a', due: '2027-01-01' }),
    item({ id: 'b', due: '2027-01-05' }),
    item({ id: 'c', due: '2027-01-05', review: { reason: 'r', fields: ['due'] } }),
    item({ id: 'd', due: '2027-01-09' }),
    item({ id: 'e', due: '2027-01-01', status: 'done' }),
  ];
  it('counts due today, overdue and review', () => {
    expect(counts(items, '2027-01-05')).toEqual({ dueToday: 2, overdue: 1, review: 1, open: 4 });
  });
  it('lists overdue first, then today', () => {
    expect(priorities(items, '2027-01-05').map(i => i.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('reminders', () => {
  it('schedules only future reminders on open tasks, soonest first', () => {
    const now = Date.parse('2027-03-10T12:00:00Z');
    const list = upcomingReminders([
      item({ id: 'past', remindAt: '2027-03-10T11:00:00Z' }),
      item({ id: 'later', remindAt: '2027-03-15T18:00:00Z' }),
      item({ id: 'soon', remindAt: '2027-03-10T19:00:00Z' }),
      item({ id: 'done', remindAt: '2027-03-11T19:00:00Z', status: 'done' }),
    ], now);
    expect(list.map(i => i.id)).toEqual(['soon', 'later']);
  });
  it('keeps 2 pm at 2 pm across the daylight saving change', () => {
    expect(localToUtc('2027-03-12', 14, 0, 'America/New_York')).toBe('2027-03-12T19:00:00.000Z');
    expect(localToUtc('2027-03-15', 14, 0, 'America/New_York')).toBe('2027-03-15T18:00:00.000Z');
  });
});

describe('repeating tasks on the phone', () => {
  const NY = 'America/New_York';
  const repeat = { every: 'week' as const, days: [1, 4], tz: NY, seriesId: 'series-0001' };
  const now = new Date('2026-12-16T17:00:00Z'); // Wednesday noon in New York
  const done = item({ id: 'series-0001', text: 'Gym', due: '2026-12-14', remindAt: '2026-12-14T23:30:00Z', remindTz: NY, repeat, status: 'done', who: 'Coach' });

  it('makes the next task with the same id the server would use, reminder at the same clock time', () => {
    const n = nextRepeat(done, null, now)!;
    expect(n.item).toMatchObject({ id: 'series-0001-r20261217', status: 'open', due: '2026-12-17', text: 'Gym', who: 'Coach', repeat, pending: true });
    expect(n.item.remindAt).toBe('2026-12-17T23:30:00.000Z'); // 6:30 pm in New York
    expect(n.fields).toMatchObject({ kind: 'task', text: 'Gym', due: '2026-12-17', repeat, remindTz: NY });
    expect(n.item.doneAt).toBeUndefined();
  });

  it('does nothing when the next task is already there, or the task does not repeat', () => {
    const n = nextRepeat(done, null, now)!;
    expect(nextRepeat(done, n.item, now)).toBeNull();
    expect(nextRepeat({ ...done, repeat: undefined }, null, now)).toBeNull();
    expect(nextRepeat({ ...done, status: 'open' }, null, now)).toBeNull();
  });

  it('brings back a next task that an undo removed', () => {
    const n = nextRepeat(done, null, now)!;
    expect(nextRepeat(done, { ...n.item, status: 'deleted', version: 3 }, now)!.item.version).toBe(3);
  });

  it('"Stop repeating" removes the rule', () => {
    expect(applyFields(item({ repeat }), { repeat: null }, 'x').repeat).toBeUndefined();
  });
});
