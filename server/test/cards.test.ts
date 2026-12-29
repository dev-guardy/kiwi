import { describe, expect, it } from 'vitest';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { parseMail } from '../src/parse/mail.ts';

const bytes = (lines: string[]) => new Uint8Array(Buffer.from(lines.join('\r\n')));
const rows = async (name: string, lines: string[]) => {
  const data = bytes(lines);
  const file = await parseFile(data, detectFormat(data, name)!);
  return { title: file.titleHint, rows: file.lines.map((l) => l.text) };
};
const event = (...fields: string[]) => ['BEGIN:VEVENT', ...fields, 'END:VEVENT'];

describe('a calendar', () => {
  it('is a table with a row for each event, in the order of their days', async () => {
    const read = await rows('team.ics', [
      'BEGIN:VCALENDAR',
      'X-WR-CALNAME:Harbour works',
      'X-WR-TIMEZONE:Europe/Oslo',
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Oslo',
      'BEGIN:STANDARD',
      'DTSTART:19701025T030000',
      'END:STANDARD',
      'END:VTIMEZONE',
      ...event(
        'SUMMARY:Crane inspection\\, quay 4',
        'DTSTART;TZID=Europe/Oslo:20260314T090000',
        'DTEND;TZID=Europe/Oslo:20260314T103000',
        'ORGANIZER;CN="Holm, Ida":mailto:ida@example.test',
        'ATTENDEE;CN=Per Lund;PARTSTAT=ACCEPTED:mailto:per@example.test',
        'ATTENDEE:mailto:siv@example.test',
        'DESCRIPTION:Bring the certificates.\\nOut of use until th',
        ' e inspector has signed.',
        'BEGIN:VALARM',
        'DESCRIPTION:Reminder',
        'END:VALARM',
      ),
      ...event('SUMMARY:Quay 2 closed', 'DTSTART;VALUE=DATE:20260401', 'DTEND;VALUE=DATE:20260404'),
      ...event(
        'SUMMARY:Safety round',
        'DTSTART:20260106T080000Z',
        'DTEND:20260106T083000Z',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260630T000000Z',
        'STATUS:CANCELLED',
      ),
      'END:VCALENDAR',
    ]);
    expect(read).toEqual({
      title: 'Harbour works',
      rows: [
        '| 일정 | 날짜 | 시간 | 반복 | 주최 | 참석 | 상태 | 내용 |',
        '| Safety round | 2026-01-06 | 09:00–09:30 (Europe/Oslo) | 매주, 화요일, 2026-06-30까지 |  |  | 취소 |  |',
        '| Crane inspection, quay 4 | 2026-03-14 | 09:00–10:30 (Europe/Oslo) |  | Holm, Ida | Per Lund, siv@example.test |  | Bring the certificates. Out of use until the inspector has signed. |',
        '| Quay 2 closed | 2026-04-01 – 2026-04-03 |  |  |  |  |  |  |',
      ],
    });
  });

  it('is part of the letter that asks its readers to come, and a file of its own when it only lists', async () => {
    const letter = (method: string) =>
      bytes([
        'From: ida@example.test',
        'Subject: Crane inspection',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b"',
        '',
        '--b',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Please come.',
        '--b',
        'Content-Type: text/calendar; name="invite.ics"',
        'Content-Disposition: attachment; filename="invite.ics"',
        '',
        'BEGIN:VCALENDAR',
        `METHOD:${method}`,
        ...event('SUMMARY:Crane inspection', 'DTSTART;VALUE=DATE:20260314', 'LOCATION:Quay 4'),
        'END:VCALENDAR',
        '--b--',
      ]);
    const told = async (method: string) => (await parseMail(letter(method), 'eml')).lines.slice(-2).map((l) => l.text);
    expect(await told('REQUEST')).toEqual(['| 일정 | 날짜 | 장소 |', '| Crane inspection | 2026-03-14 | Quay 4 |']);
    expect(await told('PUBLISH')).toEqual(['Please come.', '첨부 파일: invite.ics']);
  });
});

describe('an address book', () => {
  it('is a table with a row for each person, whatever way their letters are written', async () => {
    const { rows: read } = await rows('people.vcf', [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'N:Holm;Ida;;;',
      'FN:Ida Holm',
      'ORG:Harbour Works;Cranes',
      'TITLE:Lead inspector',
      'item1.TEL;TYPE=CELL:+47 555 01 001',
      'TEL;TYPE=WORK:+47 555 01 002',
      'ADR;TYPE=WORK:;;4 Quay Road;Bergen;;5003;Norway',
      'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQ',
      ' AAAQABAAD',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:2.1',
      'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=EC=84=9C;=EB=88=84=EB=A6=AC;;;',
      'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=EC=84=9C=EB=88=84=',
      '=EB=A6=AC',
      'TEL;CELL:010-5550-0102',
      'END:VCARD',
    ]);
    expect(read).toEqual([
      '| 이름 | 소속 | 직책 | 전화 | 주소 |',
      '| Ida Holm | Harbour Works Cranes | Lead inspector | +47 555 01 001, +47 555 01 002 | 4 Quay Road Bergen 5003 Norway |',
      '| 서누리 |  |  | 010-5550-0102 |  |',
    ]);
  });
});
