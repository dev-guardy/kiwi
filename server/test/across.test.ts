/** Two concepts found to be one: whose name and page stay. */
import { afterEach, describe, expect, it } from 'vitest';
import { keptOf } from '../src/compile/across.ts';
import { config } from '../src/config.ts';

const was = config.contentLang;
afterEach(() => {
  written(was);
});
const written = (contentLang: string) => Object.assign(config, { contentLang });

const kept = (a: [string, number], b: [string, number]) =>
  keptOf({ name: a[0], documents: a[1] }, { name: b[0], documents: b[1] }).map((x) => x.name);

describe('of two concepts found to be one', () => {
  it('keeps the name in the language of the wiki, however many documents speak of the other', () => {
    written('ko');
    expect(kept(['Larkfield', 9], ['라크필드', 1])).toEqual(['라크필드', 'Larkfield']);
    expect(kept(['라크필드', 1], ['Larkfield', 9])).toEqual(['라크필드', 'Larkfield']);
    written('en');
    expect(kept(['라크필드', 9], ['Larkfield', 1])).toEqual(['Larkfield', '라크필드']);
  });

  it('keeps the one more documents speak of where both are in one script, the first where they are level', () => {
    written('ko');
    expect(kept(['공정위', 2], ['공정거래위원회', 5])).toEqual(['공정거래위원회', '공정위']);
    expect(kept(['공정위', 2], ['공정거래위원회', 2])).toEqual(['공정위', '공정거래위원회']);
    // A name in both scripts is in the wiki's own as well: neither is the foreign one.
    expect(kept(['QR 코드', 1], ['QR', 4])).toEqual(['QR', 'QR 코드']);
  });
});
