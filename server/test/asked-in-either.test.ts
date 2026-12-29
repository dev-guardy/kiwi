/**
 * A wiki written in English that is given Korean files is asked about them in Korean, and one written in Korean in English:
 * what people say as they ask for somebody or for a day is known in all of the languages (content/index.ts, `asked`).
 * No model is set here: a word is known by what it is, and not by its vector.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.CONTENT_LANG = 'en';
});

import { askedWhen } from '../src/people/ask-when.ts';
import { periodIn } from '../src/people/period.ts';
import type { Known } from '../src/people/store.ts';
import { named } from '../src/people/told.ts';
import { heardOf, knownOf, partsOfName } from './helpers/people.ts';

const TODAY = '2027-01-04';
const period = (q: string) => {
  const p = periodIn(q, TODAY, () => []);
  return p && `${p.from} ${p.to}`;
};

const HR = ['가온상사', '인사총무팀'];
const known = knownOf({
  phones: {
    title: '가온상사 직원 연락처',
    seats: [
      { person: '강나연', units: HR, rank: '부장', post: '팀장', phones: ['3478'] },
      { person: '류준서', units: HR, rank: '차장', about: '연말정산, 문의 담당', phones: ['5552'] },
      { person: '서지안', units: HR, rank: '과장', about: '급여 계산 및 지급', phones: ['255'] },
      { person: '김하늘', units: ['가온상사', '영업팀'], rank: '대리', about: '사무실 비품', phones: ['7314'] },
    ],
  },
});
const ask = (k: Known, q: string) => {
  k.directory.heard.set(q, heardOf(q));
  for (const w of [q, ...q.split(/\s+/)]) if (!k.parts.has(w)) k.parts.set(w, partsOfName(w));
};
const found = async (q: string) => {
  ask(known, q);
  return (await named(known, q, 20, true))?.people.map((p) => p.name) ?? null;
};

describe('a wiki in one language, asked in the other', () => {
  it('knows the days by what they are called in both', () => {
    expect(period('3월 일정')).toBe('2027-03-01 2027-03-31');
    expect(period('다음 주 회의')).toBe('2027-01-11 2027-01-17');
    expect(period('2분기 마감')).toBe('2027-04-01 2027-06-30');
    expect(period('2월 초')).toBe('2027-02-01 2027-02-10');
    expect(period('second quarter deadlines')).toBe('2027-04-01 2027-06-30');
    expect(period('what is due in March')).toBe('2027-03-01 2027-03-31');
  });

  it('knows what asks when, and what is due', async () => {
    const over = { from: TODAY, to: '2027-12-31' };
    const of = async (q: string) => {
      ask(known, q);
      const { words, due, asks } = await askedWhen(known, q, over);
      return { words, due, asks };
    };
    expect(await of('1월 마감')).toEqual({ words: '', due: true, asks: true });
    expect(await of('일정')).toEqual({ words: '', due: false, asks: true });
    expect(await of('upcoming deadlines')).toEqual({ words: '', due: true, asks: true });
  });

  it('finds whoever a word asks for something of', async () => {
    for (const q of ['강나연 전화번호', '강나연 연락처', '강나연 이메일', '강나연 phone number', '인사총무팀 책임자'])
      expect([q, await found(q)]).toEqual([q, ['강나연']]);
    expect(await found('강나연 보고서')).toBeNull();
  });
});

describe('whoever looks after a matter', () => {
  it('is found by it, though the work of somebody else is told with the same word for that', async () => {
    expect(await found('급여 담당')).toEqual(['서지안']);
    expect(await found('급여 문의')).toEqual(['서지안']);
    expect(await found('연말정산 담당')).toEqual(['류준서']);
    expect(await found('담당')).toBeNull();
    expect(await found('법인카드 담당')).toBeNull();
  });

  it('is everybody of a unit, where the matter is the unit', async () => {
    expect(await found('인사총무팀 담당')).toEqual(['강나연', '류준서', '서지안']);
  });
});

describe('a word that asks for a column', () => {
  it('is no word for whoever has it in their work', async () => {
    expect(await found('강나연 사무실')).toEqual(['강나연']);
  });

  it('may stand before the number itself, though it is of three figures', async () => {
    expect(await found('255')).toEqual(['서지안']);
    expect(await found('내선 255')).toEqual(['서지안']);
    expect(await found('314')).toBeNull();
  });
});
