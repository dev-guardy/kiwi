import { describe, expect, it } from 'vitest';
import { namesSaid, putRight } from '../src/ingest/title-name.ts';
import { unheardNames } from '../src/util/aloud.ts';

describe('the name in a translated title', () => {
  const title = '별빛도서관 서고 이전 계획';

  it('is asked about where the title does not sound so', () => {
    expect(unheardNames('Seongnam Library Stacks Relocation Plan', title)).toEqual(['Seongnam']);
    expect(unheardNames('Byeolbit Library stack relocation plan', title)).toEqual([]);
    expect(unheardNames('Nurisol Daycare Center meal notice', '누리솔어린이집 급식 안내')).toEqual([]);
    expect(unheardNames('Samsung Electronics Handbook', '삼성전자 편람')).toEqual([]);
    expect(unheardNames('Pusan Harbour Bridge Traffic', '부산항대교 교통량')).toEqual([]);
    // No Korean, nothing to hear.
    expect(unheardNames('Akashi Kaikyo Bridge', '明石海峡大橋')).toEqual([]);
  });

  it('may come from the opening of the source, where the title says only what kind of document it is', () => {
    expect(unheardNames('Byeolbit Library Minutes', '회의록')).toEqual(['Byeolbit']);
    expect(unheardNames('Byeolbit Library Minutes', '회의록', '별빛도서관 운영위원회\n2026. 11. 20.')).toEqual([]);
  });

  const wrongIn = (reply: unknown) => namesSaid('other', 'Seongnam Library Plan', title, ['Seongnam'], reply);
  const said = (is: string, from: string, word = 'Seongnam') => ({ words: [{ word, from, is }] });

  it('is wrong only where it is said to be another, for a part of the title', () => {
    expect(wrongIn(said('other', '별빛'))).toEqual([{ word: 'Seongnam', from: '별빛', read: 'Byeolbit' }]);
    // The name the title has, a name it does not have, the whole title, a word nobody asked about, another shape.
    for (const reply of [
      said('name', '별빛'),
      said('other', '한빛'),
      said('other', title),
      said('other', '별빛', 'Library'),
    ])
      expect(wrongIn(reply)).toEqual([]);
    expect(wrongIn(null)).toEqual([]);
    expect(wrongIn({ words: 3 })).toEqual([]);
  });

  it('is put right as the model writes it, where it changes nothing else', () => {
    const wrong = [{ word: 'Seongnam', from: '별빛도서관', read: 'Byeolbitdoseogwan' }];
    const right = (written: unknown, before = 'Seongnam Library Plan') =>
      putRight(before, title, wrong, { title: written });
    expect(right('Byeolbit Library Plan')).toBe('Byeolbit Library Plan');
    expect(right('Byeolbit Library Plan', 'Seongnam Starlight Library Plan')).toBe('Byeolbit Library Plan');
    // Spelled out to the last word, given another name again, or nothing at all: the name is exchanged where it stands.
    for (const written of ['Byeolbitdoseogwan Gyehoek', 'Seongbuk Library Plan', 'Library Plan', '', 3])
      expect(right(written)).toBe('Byeolbitdoseogwan Library Plan');
  });
});
