/** Conversations as messengers hand them out (parse/chat.ts): who said what, on which day. */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import type { Line } from '../src/parse/types.ts';

const said = (lines: Line[]) => lines.map((l) => (l.heading ? `# ${l.text}` : l.text));
const read = async (text: string, format: 'txt' | 'json' = 'txt') =>
  said((await parseFile(new TextEncoder().encode(text), format)).lines);

describe('a conversation kept as text', () => {
  it('has a line for each message, under its day', async () => {
    expect(
      await read(
        [
          '14.03.2026, 09:02 - Messages to this group are now secured.',
          '14.03.2026, 09:02 - Mara Quill: Boiler inspection moved to Thursday 10:00',
          '14.03.2026, 09:04 - Teo Lind: ok. who tells the tenants?',
          '15.03.2026, 18:20 - Mara Quill: I will. Notice goes up tonight',
          'and a mail to the third floor',
          '',
          '15.03.2026, 18:21 - Teo Lind: thanks',
        ].join('\n'),
      ),
    ).toEqual([
      '# 2026-03-14',
      '[09:02] Messages to this group are now secured.',
      '[09:02] Mara Quill: Boiler inspection moved to Thursday 10:00',
      '[09:04] Teo Lind: ok. who tells the tenants?',
      '# 2026-03-15',
      '[18:20] Mara Quill: I will. Notice goes up tonight',
      'and a mail to the third floor',
      '[18:21] Teo Lind: thanks',
    ]);
  });

  it('reads a day written two ways by the days around it, and leaves it as written where they do not say', async () => {
    const chat = (days: string[]) =>
      read(days.map((d, i) => `[${d}, 9:0${i}:11\u202fAM] ${i % 2 ? 'Teo' : 'Mara'}: ${i}`).join('\n'));
    expect((await chat(['3/9/26', '3/12/26', '3/14/26', '4/1/26'])).filter((l) => l.startsWith('#'))).toEqual([
      '# 2026-03-09',
      '# 2026-03-12',
      '# 2026-03-14',
      '# 2026-04-01',
    ]);
    expect((await chat(['3/4/26', '3/5/26', '3/6/26', '3/7/26']))[0]).toBe('# 3/4/26');
  });

  it('knows the other ways messengers write one', async () => {
    expect(
      await read(
        [
          '--------------- 2026년 3월 14일 토요일 ---------------',
          '[서누리] [오전 9:02] 보일러 점검 목요일 10시로 옮김',
          '[류도담] [오전 9:03] 안내는 누가 하나요?',
          '[서누리] [오전 9:04] 제가 할게요',
        ].join('\n'),
      ),
    ).toEqual([
      '# 2026-03-14',
      '[오전 9:02] 서누리: 보일러 점검 목요일 10시로 옮김',
      '[오전 9:03] 류도담: 안내는 누가 하나요?',
      '[오전 9:04] 서누리: 제가 할게요',
    ]);
    expect(
      await read('[09:02] <mara> is the pump on?\n[09:03] <teo> since eight\n[09:03] <mara> good\n[09:05] <teo> bye'),
    ).toEqual(['[09:02] mara: is the pump on?', '[09:03] teo: since eight', '[09:03] mara: good', '[09:05] teo: bye']);
    expect(
      await read(
        '[14/03/2026 09:02] mara\nis the pump on?\n\n[14/03/2026 09:03] teo\nsince eight\n\n[14/03/2026 09:04] mara\ngood',
      ),
    ).toEqual(['# 2026-03-14', '[09:02] mara: is the pump on?', '[09:03] teo: since eight', '[09:04] mara: good']);
  });

  it('is not made of a programme with times, or of a log', async () => {
    const programme = await read(
      '09:00 Opening: the hall\n09:30 Tides: Ida Fenn\n10:15 Break: tea\n10:30 Lamps: Ole Brandt',
    );
    expect(programme[0]).toBe('09:00 Opening: the hall');
    const log = await read(
      Array.from(
        { length: 8 },
        (_, i) => `2026-03-14 09:0${i}:11 lamp ${i} is lit and the pump behind it runs again now`,
      ).join('\n'),
    );
    expect(log).toHaveLength(8);
  });
});

describe('a conversation kept as data', () => {
  it('is read as one, wherever its messages lie', async () => {
    const export_ = {
      name: 'Harbour works',
      messages: [
        { id: 1, type: 'service', date: '2026-03-14T08:59:00', actor: 'Mara Quill', action: 'create_group' },
        { id: 2, date: '2026-03-14T09:02:11', from: 'Mara Quill', text: 'Crane is back' },
        { id: 3, date: '2026-03-14T09:03:00', from: 'Teo Lind', text: ['see ', { type: 'link', text: 'the plan' }] },
        { id: 4, date: '2026-03-15T07:00:00', from: 'Mara Quill', text: 'First load at ten' },
      ],
    };
    expect(await read(JSON.stringify(export_), 'json')).toEqual([
      'name: Harbour works',
      '# 2026-03-14',
      '[09:02] Mara Quill: Crane is back',
      '[09:03] Teo Lind: see the plan',
      '# 2026-03-15',
      '[07:00] Mara Quill: First load at ten',
    ]);
  });

  it('is not made of a list of articles, each by another author', async () => {
    const lines = await read(
      JSON.stringify(
        ['Ida Fenn', 'Ole Brandt', 'Mara Quill', 'Teo Lind'].map((author, i) => ({
          date: `2026-03-1${i}`,
          author,
          title: `Tide ${i}`,
          text: 'High water',
        })),
      ),
      'json',
    );
    expect(lines.some((l) => l.startsWith('['))).toBe(false);
  });
});
