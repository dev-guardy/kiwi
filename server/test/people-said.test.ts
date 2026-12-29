import { describe, expect, it } from 'vitest';
import { checkSaid, cutAt, ReadReply } from '../src/people/said.ts';

const passage = (text: string, n = 1, over = '') => ({ segment_id: `s${n}`, n, text, over });
const read = (reply: object, ...texts: string[]) =>
  checkSaid(
    ReadReply.parse(reply),
    texts.map((t, i) => passage(t, i + 1)),
    '점검 안내',
  );

describe('what a model read of a text', () => {
  it('has a time only in the words of the passage, and says which words were not', () => {
    const text = '각 부서는 점검 담당자 명단을 2027. 3. 5.(금)까지 총무팀에 낸다.';
    const duty = (when: string) => ({
      duties: [{ who: '각 부서', what: '점검 담당자 명단 제출', when, to: '총무팀', p: 1 }],
    });
    const { said, unsaid } = read(duty('2027. 3. 5.(금)까지'), text);
    expect(said.duties[0]).toMatchObject({ who: '각 부서', when: '2027. 3. 5.(금)까지', to: '총무팀' });
    expect(unsaid).toEqual([]);
    const turned = read(duty('2027-03-05까지'), text);
    expect(turned.said.duties[0]!.when).toBeNull();
    expect(turned.unsaid).toEqual(['2027-03-05까지']);
  });

  it('has a number only as it is printed, and nobody whose name is not there', () => {
    const { said, unsaid } = read(
      {
        people: [
          { name: '김하늘', unit: ['총무팀'], post: '팀장', phone: '02-555-0101', p: 1 },
          { name: '박서준', unit: ['총무팀'], phone: '02-555-0102', p: 1 },
          { name: null, post: '고객 안내 창구', unit: ['영업부'], phone: '1588-0100', p: 2 },
        ],
      },
      '총무팀 팀장 김하늘 (02-555-0101)',
      '문의는 고객 안내 창구(1588-0100)로 한다.',
    );
    expect(said.seats.map((s) => [s.person, s.post, s.contact.phones[0]?.number, s.segment_id])).toEqual([
      ['김하늘', '팀장', '02-555-0101', 's1'],
      [null, '고객 안내 창구', '1588-0100', 's2'],
    ]);
    expect(unsaid).toEqual(['영업부']);
  });

  it('has the post a heading gives those under it, put together with the unit of each', () => {
    const reply = {
      people: [
        { name: '박서준', unit: ['가온상사', '부산지사'], post: '부산지사장', p: 1 },
        { name: '이도윤', unit: ['가온상사', '대구지사'], post: '대구지사장', p: 1 },
      ],
    };
    const posts = (text: string, over = '') =>
      checkSaid(ReadReply.parse(reply), [passage(text, 1, over)], '가온상사 안내').said.seats.map((s) => s.post);
    const rows = '| 부산지사 | 박서준 |\n| 대구지사 | 이도윤 |';
    expect(posts(`| 산하 지사장 |\n| --- | --- |\n${rows}`)).toEqual(['부산지사장', '대구지사장']);
    expect(posts(rows, '가온상사 안내 > 지사장')).toEqual(['부산지사장', '대구지사장']);
    // No heading says so, or the words are only another's: nobody is made a head by the reader.
    expect(posts(`| 지사 |\n${rows}`)).toEqual([null, null]);
    expect(posts(`| 광주지사장 | 최지우 |\n${rows}`)).toEqual([null, null]);
  });

  it('has an address that is only the way to reach a unit as that of the unit', () => {
    const line = 'Comments go to the Standards Office: standards@larkfield.example';
    const { said } = read(
      { people: [{ name: null, post: null, unit: ['Standards Office'], email: 'standards@larkfield.example', p: 1 }] },
      line,
    );
    expect(said.seats.map((s) => [s.person, s.post, s.units, s.contact.email])).toEqual([
      [null, null, ['Standards Office'], 'standards@larkfield.example'],
    ]);
    expect(read({ people: [{ email: 'standards@larkfield.example', p: 1 }] }, line).said.seats).toEqual([]);
  });

  it('has the desks of a unit in it, where several numbers are told by the unit and a mark', () => {
    const desk = (unit: string, phone: string) => ({ name: null, unit: ['가온상사', unit], phone, p: 1 });
    const seats = (...people: object[]) =>
      read(
        { people },
        '가온상사 인사기획과-총괄 02-555-0101, 인사기획과-교육 02-555-0102, 인력과-채용 02-555-0103',
      ).said.seats.map((s) => [s.units.join('>'), s.post]);
    const all = [
      desk('인사기획과-총괄', '02-555-0101'),
      desk('인사기획과-교육', '02-555-0102'),
      desk('인력과-채용', '02-555-0103'),
    ];
    expect(seats(...all)).toEqual([
      ['가온상사>인사기획과', '인사기획과-총괄'],
      ['가온상사>인사기획과', '인사기획과-교육'],
      ['가온상사>인력과', '인력과-채용'],
    ]);
    // By itself it may be what the unit is called.
    expect(seats(desk('인사기획과-총괄', '02-555-0101'))).toEqual([['가온상사>인사기획과-총괄', null]]);
  });

  it('takes the number of a letter for no telephone', () => {
    const phones = (text: string, ...told: string[]) =>
      read({ people: told.map((phone) => ({ name: null, unit: ['총무팀'], phone, p: 1 })) }, text).said.seats.map(
        (x) => x.contact.phones[0]!.number,
      );
    expect(phones('회신: 총무팀-3288(2026. 4. 8.), 총무팀 - 3289', '3288', '총무팀-3288', '3289')).toEqual([]);
    expect(phones('총무팀 3288, 대표)900 - 5055,5056', '3288', '900 - 5055,5056')).toEqual(['3288', '900 - 5055,5056']);
    expect(phones('총무팀-02-555-0101', '02-555-0101')).toEqual(['02-555-0101']);
  });

  it('takes no sample of how a notice is worded for a team and its number', () => {
    const { said } = read(
      {
        people: [
          { name: null, unit: ['○○○ 팀', '총무 담당'], phone: '000-0000-0000', p: 1 },
          { name: 'OOO', unit: ['총무팀'], phone: '02-000-0000', p: 1 },
          { name: null, unit: ['총무팀'], phone: '1588-0000', p: 2 },
        ],
        units: [{ name: '총무 담당', under: '○○○ 팀', p: 1 }],
      },
      '신고는 ○○○ 팀 총무 담당(000-0000-0000)이나 총무팀 OOO(02-000-0000)에게 한다.',
      '총무팀 1588-0000',
    );
    expect(said.seats.map((x) => [x.person, x.units, x.contact.phones.map((n) => n.number)])).toEqual([
      [null, ['총무팀'], ['1588-0000']],
    ]);
    expect(said.units).toEqual([]);
  });

  it('cuts what is long at a word', () => {
    expect(cutAt('Acting Director of Standards and Technology', 60)).toBe(
      'Acting Director of Standards and Technology',
    );
    expect(cutAt('Acting Director of Standards and Technology', 35)).toBe('Acting Director of Standards and');
    expect(cutAt('Acting Director of Standards', 18)).toBe('Acting Director of');
    expect(cutAt('가나다라마바사', 4)).toBe('가나다라');
  });

  it('leaves out what is said of nobody and of no time, and what the passage does not bear out', () => {
    const { said } = read(
      { duties: [{ what: '안전 수칙 준수' }, { who: '총무팀', what: '해외 지사 임대차 계약 갱신' }] },
      '총무팀은 안전 수칙을 지킨다.',
    );
    expect(said.duties).toEqual([]);
  });

  it('is as of the day a passage or the title gives', () => {
    expect(read({ as_of: '2027-03-05' }, '작성일 2027년 3월 5일').said.as_of).toEqual(['2027-03-05']);
    expect(read({ as_of: '2027-03-05' }, '작성일 없음').said.as_of).toEqual([]);
  });
});
