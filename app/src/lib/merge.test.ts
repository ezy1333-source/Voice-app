import { describe, expect, it } from 'vitest';
import { localToUtc } from './dates';
import { applyFields, counts, mergeFromServer, priorities, upcomingReminders } from './merge';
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
