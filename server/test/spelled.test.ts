import { describe, expect, it } from 'vitest';
import { Spelled, spellingOf } from '../src/api/spelled.ts';

describe('a name of the question misspelt in the answer', () => {
  const right = spellingOf('GR가온로보틱스의 내년 영업이익 전망은?', ['GR가온로보틱스 매출총이익 120, 영업이익률 12%']);

  it('is put right, with what it carries after it', () => {
    expect(right('GR가온로보닉스의')).toBe('GR가온로보틱스의');
    expect(right('GR가온로보닉스')).toBe('GR가온로보틱스');
  });

  it('is left where it is another word: one the sources have, one that ends or begins otherwise, a short one', () => {
    expect(right('영업이익률은')).toBe('영업이익률은');
    expect(right('영업이익을')).toBe('영업이익을');
    expect(right('GR가온로보틱스가')).toBe('GR가온로보틱스가');
    expect(right('내후년')).toBe('내후년');
    expect(spellingOf('경쟁채용 요건', ['경력채용은 …'])('경력채용은')).toBe('경력채용은');
  });

  it('is no figure', () => {
    expect(spellingOf('2026년 12450원 전망', [])('12350원')).toBe('12350원');
  });

  it('is found however the text arrives', () => {
    let shown = '';
    const s = new Spelled(right, (t) => {
      shown += t;
    });
    for (const d of ['GR가온', '로보', '닉스', '의 영업이익은 ', '120이다', '[1].']) s.push(d);
    s.end();
    expect(shown).toBe('GR가온로보틱스의 영업이익은 120이다[1].');
  });
});
