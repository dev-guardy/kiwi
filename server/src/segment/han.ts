/** Numbers as Chinese and Japanese write them: "二十七", "百二十三", "一百零三", "２７". Pure. */

/** The characters such a number is said in, for a class of a pattern. */
export const HAN = '〇零一二三四五六七八九十百千两兩0-9０-９';
const DIGITS = '〇一二三四五六七八九';
const worth = (c: string) => Math.max(0, DIGITS.indexOf(c));

/** The number said; 0 where the words say none. */
export function hanNumber(said: string): number {
  const plain = said
    .normalize('NFKC')
    .replace(/[两兩]/g, '二')
    .replace(/零/g, '〇');
  if (/^\d+$/.test(plain)) return Number(plain);
  // "一二三", the figures one by one.
  if (/^[〇一二三四五六七八九]{2,}$/.test(plain)) return Number([...plain].map(worth).join(''));
  let [sum, one] = [0, 0];
  for (const c of plain) {
    const by = { 十: 10, 百: 100, 千: 1000 }[c];
    if (by) {
      sum += (one || 1) * by;
      one = 0;
    } else one = /\d/.test(c) ? one * 10 + Number(c) : worth(c);
  }
  return sum + one;
}

/** The ways a number is written in characters: "百二十三" in Japanese, "一百二十三" in Chinese, "一百零三" and "百三". */
export function hanSaid(n: number): string[] {
  if (!Number.isInteger(n) || n < 1 || n > 9999) return [];
  const write = (chinese: boolean): string => {
    let out = '';
    let gap = false;
    for (const [by, name] of [
      [1000, '千'],
      [100, '百'],
      [10, '十'],
      [1, ''],
    ] as const) {
      const d = Math.floor(n / by) % 10;
      if (!d) {
        gap = !!out;
        continue;
      }
      // Ten alone is 十 in either; a hundred is 一百 in Chinese, and ten after it 一十.
      const one = d === 1 && by > 1 && (!chinese || (by === 10 && !out));
      out += `${gap && chinese ? '零' : ''}${one ? '' : DIGITS[d]}${name}`;
      gap = false;
    }
    return out;
  };
  return [...new Set([write(false), write(true)])];
}
