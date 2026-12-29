import { describe, expect, it } from 'vitest';
import { type IcsEvent, icsOf } from '../src/util/ics.ts';

const event = (x: Partial<IcsEvent>): IcsEvent => ({
  id: 'a',
  on: '2027-01-20',
  time: null,
  title: 'Stock check',
  place: null,
  about: '',
  url: null,
  ...x,
});
const lines = (...events: IcsEvent[]) => icsOf('KiWi', events, new Date('2027-01-04T01:02:03.456Z')).split('\r\n');

describe('days as a calendar file', () => {
  it('has whole days end the day after the last of them', () => {
    expect(lines(event({}))).toEqual(
      expect.arrayContaining(['DTSTART;VALUE=DATE:20270120', 'DTEND;VALUE=DATE:20270121', 'DTSTAMP:20270104T010203Z']),
    );
    expect(lines(event({ from: '2027-01-30', on: '2027-01-31' }))).toEqual(
      expect.arrayContaining(['DTSTART;VALUE=DATE:20270130', 'DTEND;VALUE=DATE:20270201']),
    );
  });

  it('writes an hour as the source has it, in no time zone', () => {
    const all = lines(event({ time: '14:30' }));
    expect(all).toContain('DTSTART:20270120T143000');
    expect(all.some((l) => l.startsWith('DTEND'))).toBe(false);
  });

  it('has what comes back every week once, with its days, for good or until the last of them', () => {
    const every = lines(event({ time: '10:00', weekly: { on: [1, 4] } }));
    expect(every).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,TH');
    expect(every.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    // The last day is of the same kind as the first: an hour with an hour, a day with a day.
    expect(lines(event({ time: '10:00', weekly: { on: [3], until: '2027-02-28' } }))).toContain(
      'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270228T235959',
    );
    expect(lines(event({ weekly: { on: [3], until: '2027-02-28' } }))).toContain(
      'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270228',
    );
  });

  it('keeps signs that end a value, and line breaks, out of the way', () => {
    const all = lines(event({ title: 'Stock; doors, keys', about: 'one\ntwo' }));
    expect(all).toContain('SUMMARY:Stock\\; doors\\, keys');
    expect(all).toContain('DESCRIPTION:one\\ntwo');
  });

  it('folds a line at 75 bytes and never in a letter', () => {
    const title = '가나다라마바사아자차카타파하'.repeat(6);
    const file = icsOf('KiWi', [event({ title })]);
    for (const l of file.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(file.replaceAll('\r\n ', '')).toContain(`SUMMARY:${title}`);
  });
});
