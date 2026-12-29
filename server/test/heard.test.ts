import { describe, expect, it } from 'vitest';
import { askedNames, heardIn, namesOf, ordinaryWords, underOtherNames } from '../src/search/heard.ts';
import {
  lettersFirst,
  lettersOf,
  soundAlike,
  soundOfHangul,
  soundsOfLatin,
  writtenBySound,
} from '../src/search/sounds.ts';

const alike = (hangul: string, latin: string) =>
  Math.max(0, ...soundsOfLatin(latin).map((s) => soundAlike(soundOfHangul(hangul)!, s)));

describe('a name in Hangul and in Latin letters', () => {
  it.each([
    ['가온로보틱스', 'GaonRobotics'],
    ['헬리오스', 'Helios'],
    ['트랜스폰더', 'Transponder'],
    ['파트너드라이브', 'Partnerdrive'],
    ['다이나믹모션', 'Dynamic Motion'],
    ['토리첼리', 'Torricelli'],
    ['엔비타', 'Nvita'],
    ['쿠버네티스', 'Kubernetes'],
    ['마이크로필름', 'Microfilm'],
    ['오토메이션', 'Automation'],
    ['스미스', 'Smith'],
  ])('knows %s as %s', (hangul, latin) => {
    expect(alike(hangul, latin)).toBeGreaterThan(0);
  });

  it.each([
    ['클라우드', 'Growth'], // a hard consonant is not a soft one
    ['헬리오스', 'Alias'], // an h that is written is said
    ['생산', 'Sensing'],
    ['보스턴', 'Austin'],
  ])('does not take %s for %s', (hangul, latin) => {
    const sound = soundOfHangul(hangul)!;
    expect(writtenBySound(hangul, sound) ? alike(hangul, latin) : 0).toBe(0);
  });

  it('takes a word of Korean for no foreign one', () => {
    for (const word of ['생산', '반드시', '규정', '보고서', '만드는', '인사위원회'])
      expect(writtenBySound(word)).toBe(false);
    for (const word of ['헬리오스', '트랜스폰더', '쿠버네티스']) expect(writtenBySound(word)).toBe(true);
  });

  it('reads an abbreviation spelled out, alone or before a name', () => {
    expect(lettersOf('지알엑스')).toBe('GRX');
    expect(lettersOf('비엠더블유')).toBe('BMW');
    expect(lettersOf('유지')).toBeUndefined();
    expect(lettersOf('이유')).toBeUndefined();
    expect(lettersFirst('지알엑스상사')).toEqual([{ letters: 'GRX', said: '지알엑스' }]);
    expect(lettersFirst('엔지니어')).toEqual([]);
  });
});

describe('the names a passage writes', () => {
  const text = 'Helios is a maker of lamps. The Helios Lamp by GRX sells well.\nLamp sales rose.';

  it('are the words with a capital that its source writes with no other', () => {
    const names = heardIn(text, ordinaryWords([text, 'every lamp in the harbour'])).map((n) => n.split('|')[1]);
    expect(names).toContain('Helios');
    expect(names).toContain('GRX');
    expect(names).not.toContain('Lamp');
  });

  it('are those in Hangul too that are written by their sound', () => {
    expect(heardIn('트랜스폰더의 점검 주기', new Set())).toEqual(['TLNSPNT|트랜스폰더']);
    expect(heardIn('지알엑스상사는 등대를 관리한다', new Set())).toContain('=GRX|지알엑스');
  });
});

describe('what a query names, as its sources write it', () => {
  const of = (q: string, names: Array<[string, number]>) =>
    namesOf(
      askedNames(q),
      names.map(([name, count]) => ({ name, count })),
    );

  it('finds the name in the other letters, its particle aside', () => {
    expect(of('트랜스폰더의 점검 주기는?', [['Transponder', 3]])).toEqual([{ said: '트랜스폰더', as: 'Transponder' }]);
    expect(
      of('지알엑스의 매출', [
        ['GRX', 9],
        ['GR', 2],
      ]),
    ).toEqual([{ said: '지알엑스', as: 'GRX' }]);
    expect(of('GRX 계약 상대', [['지알엑스', 4]])).toEqual([{ said: 'GRX', as: '지알엑스' }]);
  });

  it('leaves a name alone that the wiki writes as the query does', () => {
    expect(
      of('트랜스폰더 점검', [
        ['트랜스폰더', 60],
        ['Transponder', 2],
      ]),
    ).toEqual([]);
  });

  it('writes the query with it', () => {
    expect(underOtherNames('트랜스폰더의 점검 주기는?', [{ said: '트랜스폰더', as: 'Transponder' }])).toBe(
      'Transponder의 점검 주기는?',
    );
  });
});
