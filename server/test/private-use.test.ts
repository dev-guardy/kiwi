/** Characters only 한글 knows (parse/private-use.ts): drawn as the letters and signs they are printed as. */
import { describe, expect, it } from 'vitest';
import { readPrivate } from '../src/parse/private-use.ts';
import type { Line } from '../src/parse/types.ts';

async function read(text: string, more: Partial<Line> = {}, old = false): Promise<string> {
  const lines: Line[] = [{ text, ...more }];
  await readPrivate(lines, { old });
  return lines[0]!.text;
}

describe('characters of a private area', () => {
  it('are the brackets, numbers and quotes they are printed as', async () => {
    expect(await read('\u{F0854}등대법\u{F0855}에 따라')).toBe('『등대법』에 따라');
    expect(await read('\u{F02B1} 켜는 때')).toBe('① 켜는 때');
    expect(await read('\u{F0850}등대\u{F0851}')).toBe('‘등대’');
  });

  it('are the first letter of the name of 한글 where it was typed as one sign', async () => {
    expect(await read('\uF53A글 2010으로 쓴 문서')).toBe('한글 2010으로 쓴 문서');
  });

  it('are a bullet where nothing knows the sign and it opens a line', async () => {
    expect(await read('\u{F0FF0} 등대를 켠다')).toMatch(/^• 등대를 켠다$/);
  });

  it('are a bullet where a PDF says nothing of the glyph and it marks what follows, and nothing elsewhere', async () => {
    expect(await read('\uF000등대 관리 과정')).toBe('• 등대 관리 과정');
    expect(await read('| 6~9급 | \uF000 등대 과정 |')).toBe('| 6~9급 | • 등대 과정 |');
    expect(await read('과제로는 \uF000 등대의 점검, \uF000 부표의 점검을')).toBe(
      '과제로는 • 등대의 점검, • 부표의 점검을',
    );
    expect(await read('직 위   성 명 \uF000')).toBe('직 위   성 명 ');
    expect(await read('| 성 명 \uF000 |')).toBe('| 성 명  |');
  });

  it('leave a text without any as it is', async () => {
    const text = '등대를 『켜는』 ① 때 ✓ 😀';
    expect(await read(text)).toBe(text);
  });
});
