/**
 * Telephone numbers as people write them down. Several lines share one cell, and what they have in common is written once:
 * "02-555-0134, 0135", "02) 555-0134~8", "0161 496 0153/4". Taken for one row of figures that is nobody's number, and a
 * press on it rings a stranger. So the entry is taken apart into the numbers it stands for. Pure.
 */

/** Its figures, as dialled from within the country. */
export const figures = (s: string): string =>
  s.replace(/\D/g, '').replace(/^\s*\+/.test(s) ? /^82(?=[1-9]\d{7,9}$)/ : /^82(?=[1-9]\d{8,9}$)/, '0');

/** From abroad a number is dialled without the 0 it begins with at home. */
const withoutTrunk = (figures: string): string => figures.replace(/^0/, '');
/** Fewer figures than these are the end of many a number. */
const NATIONAL = 8;
/** Whether these figures, whole or its last ones, are of that number: at home or from abroad. */
export function endsAs(number: string, asked: string): boolean {
  const [n, a] = [withoutTrunk(number), withoutTrunk(asked)];
  return number.endsWith(asked) || (a.length >= NATIONAL && n.endsWith(a)) || (n.length >= NATIONAL && a.endsWith(n));
}

/** Figures and what stands inside a number between them. */
const RUN = /\+?\d(?:[\d\-.() ]*\d)?/g;
/** A run of lines longer than this is no range of numbers but something else. */
const RANGE_MOST = 100;

/**
 * Where two whole numbers stand side by side with nothing but a space between them. A space also stands inside a number
 * ("0161 496 0153"), so the first has to be whole already, and the next to begin anew: with a 0 or a +, or after a number
 * whose own groups are joined by a hyphen.
 */
function sideBySide(run: string): string[] {
  for (const m of run.matchAll(/[ (]+(?=[+\d])/g)) {
    const [first, rest] = [run.slice(0, m.index), run.slice(m.index + m[0].length)];
    const whole = first.replace(/\D/g, '').length >= (first.startsWith('+') ? 11 : 9);
    if (whole && (/[-.]/.test(first) || /^[+0]/.test(rest))) return [first, ...sideBySide(rest)];
  }
  return [run];
}

/** Its groups of figures, the first with the + of a number from abroad. */
const groupsOf = (run: string): string[] => run.match(/\+?\d+/g) ?? [];

/** The numbers an entry stands for, as figures, in the order they are written. */
export function numbersOf(entry: string): string[] {
  const text = entry
    .normalize('NFKC')
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/[∼〜]/g, '~')
    .replace(/\s+/g, ' ');
  const out: string[] = [];
  const add = (groups: string[]) => out.push(figures(groups.join('')));
  /** The number before, whose beginning a shorter one goes on from. */
  let last: string[] = [];
  let end = 0;
  for (const m of text.matchAll(RUN)) {
    const between = text.slice(end, m.index);
    end = m.index + m[0].length;
    // Past a word it is another kind of number: "02-555-0134 ext. 21".
    if (/\p{L}/u.test(between)) last = [];
    sideBySide(m[0]).forEach((run, i) => {
      const own = groupsOf(run);
      const tail = last.at(-1) ?? '';
      const [only] = own;
      const goesOn = own.length === 1 && tail && (only!.length === tail.length || only!.length <= 2);
      if (goesOn && only!.length <= tail.length) {
        const to = tail.slice(0, tail.length - only!.length) + only;
        const [from, until] = [Number(tail), Number(to)];
        if (!i && between.includes('~') && until > from && until - from <= RANGE_MOST)
          for (let n = from + 1; n < until; n++) add([...last.slice(0, -1), String(n).padStart(tail.length, '0')]);
        last = [...last.slice(0, -1), to];
        add(last);
        return;
      }
      add(own);
      // "02-555-0134, 556-0135": what the first begins with holds of the second too.
      const head = last.slice(0, last.length - own.length);
      const alike =
        own.length > 1 && head.length > 0 && own.every((g, k) => g.length === last[head.length + k]!.length);
      if (alike) add([...head, ...own]);
      last = alike ? [...head, ...own] : own;
    });
  }
  return [...new Set(out)].filter((n) => n.length >= 2);
}
