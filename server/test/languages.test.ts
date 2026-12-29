/** What a question is written in, by its letters (search/languages.ts). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));
const { askedIn, languageName } = await import('../src/search/languages.ts');

describe('the language of a question', () => {
  it('is told where it is not the wiki’s own', () => {
    expect(askedIn('등대는 언제 켜나', 'en')).toBe('ko');
    expect(askedIn('灯台はいつ点灯しますか', 'en')).toBe('ja');
    expect(askedIn('灯塔几点开灯', 'en')).toBe('zh');
    expect(askedIn('когда зажигают маяк', 'en')).toBe('other');
    expect(askedIn('¿A qué hora se enciende el faro?', 'en')).toBe('other');
    expect(askedIn('when is the lighthouse lit', 'ko')).toBe('other');
  });

  it('is not told of a question in it, nor of a name or a code', () => {
    expect(askedIn('GR-100 등대 점등 시각', 'ko')).toBeUndefined();
    expect(askedIn('港灣 정비 훈령', 'ko')).toBeUndefined();
    expect(askedIn('when is the lighthouse lit', 'en')).toBeUndefined();
    for (const own of ['en', 'ko'] as const)
      for (const q of ['SQLite WAL', 'KS X ISO 9001', '2031', 'Garam Lighthouse'])
        expect(askedIn(q, own)).toBeUndefined();
  });

  it('has a name in the wiki’s language, where its letters say which it is', () => {
    expect(languageName('ja')).toBeTruthy();
    expect(languageName('other')).toBeUndefined();
  });
});
