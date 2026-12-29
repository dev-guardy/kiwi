/**
 * The numbers Word gives paragraphs by itself: "제3조", "가.", "2.1", "①". They are in no paragraph's text, only in
 * the file's rules for them (numbering.xml: a list's levels, each a way of counting and a pattern such as "제%1조"),
 * and are counted here as Word counts them, so that a clause is found by the number its readers know it by.
 */
import { at, child, childrenOf, type XmlElement } from './xml.ts';

interface Level {
  start: number;
  format: string;
  text: string;
  /** The level after which this one starts again; 0 for one that never does. */
  restart?: number;
  legal: boolean;
  /** Nothing stands between the number and the text. */
  joined: boolean;
  style?: string;
}
interface List {
  id: string;
  levels: Map<number, Level>;
}

export interface NumberOf {
  num: string;
  level: number;
}
/** A paragraph's number, or the depth of its bullet. */
export type Mark = { number: string; joined: boolean } | { bullet: number };

const GANADA = '가나다라마바사아자차카타파하';
const CHOSUNG = 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ';
const SINO = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const NATIVE = ['', '하나', '둘', '셋', '넷', '다섯', '여섯', '일곱', '여덟', '아홉'];
const NATIVE_TENS = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔'];
const HAN = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 24 as "이십사", "二十四": tens and units, the one of ten left out. */
const counted = (n: number, digits: readonly string[], ten: string): string => {
  if (n < 1 || n > 99) return String(n);
  const [t, u] = [Math.floor(n / 10), n % 10];
  return `${t > 1 ? digits[t] : ''}${t ? ten : ''}${u ? digits[u] : ''}`;
};
/** The most times a letter is set again to count on ("zz"); beyond it Word counts in figures as well. */
const LETTERS_AGAIN = 30;
const letters = (n: number, set: string): string => {
  const size = [...set].length;
  return n < 1 || n > size * LETTERS_AGAIN
    ? String(n)
    : [...set][(n - 1) % size]!.repeat(Math.floor((n - 1) / size) + 1);
};
function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  const steps: Array<[number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let out = '';
  for (const [v, s] of steps)
    while (n >= v) {
      out += s;
      n -= v;
    }
  return out;
}
/** A number in a circle, as far as there are such characters. */
function circled(n: number): string {
  if (n >= 1 && n <= 20) return String.fromCodePoint(0x2460 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCodePoint(0x3251 + n - 21);
  if (n >= 36 && n <= 50) return String.fromCodePoint(0x32b1 + n - 36);
  return `(${n})`;
}

/** A count in one of Word's ways of writing it (ST_NumberFormat). */
export function numberIn(format: string, n: number): string {
  switch (format) {
    case 'none':
      return '';
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n);
    case 'upperRoman':
      return roman(n);
    case 'lowerRoman':
      return roman(n).toLowerCase();
    case 'upperLetter':
      return letters(n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    case 'lowerLetter':
      return letters(n, 'abcdefghijklmnopqrstuvwxyz');
    case 'ganada':
      return letters(n, GANADA);
    case 'chosung':
      return letters(n, CHOSUNG);
    case 'koreanCounting':
    case 'koreanDigital':
      return counted(n, SINO, '십');
    case 'koreanLegal':
      return n >= 1 && n <= 99 ? `${NATIVE_TENS[Math.floor(n / 10)]}${NATIVE[n % 10]}` : String(n);
    case 'koreanDigital2':
    case 'ideographDigital':
    case 'japaneseCounting':
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'taiwaneseCounting':
    case 'taiwaneseCountingThousand':
    case 'taiwaneseDigital':
      return counted(n, HAN, '十');
    case 'decimalEnclosedCircle':
    case 'decimalEnclosedCircleChinese':
      return circled(n);
    case 'decimalEnclosedParen':
      return `(${n})`;
    case 'decimalEnclosedFullstop':
      return `${n}.`;
    case 'decimalFullWidth':
    case 'decimalFullWidth2':
      return [...String(n)].map((d) => String.fromCodePoint(0xff10 + Number(d))).join('');
    default:
      return String(n);
  }
}

const val = (el: XmlElement | undefined, name: string) => child(el, name)?.attrs['w:val'];
const count = (v: string | undefined, or: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : or);

export class Numbers {
  private readonly lists = new Map<string, List>();
  private readonly nums = new Map<string, { list: string; starts: Map<number, number>; own: Map<number, Level> }>();
  private readonly counts = new Map<string, Map<number, number>>();
  private readonly begun = new Set<string>();

  /** `styleList`: the list a numbering style is set to use, for a list that only names that style. */
  constructor(numbering: XmlElement | undefined, styleList: (style: string) => string | undefined = () => undefined) {
    const linked: Array<[string, string]> = [];
    for (const a of childrenOf(numbering, 'w:abstractNum')) {
      const id = a.attrs['w:abstractNumId'] ?? '';
      const levels = new Map<number, Level>();
      for (const l of childrenOf(a, 'w:lvl')) levels.set(count(l.attrs['w:ilvl'], 0), levelOf(l));
      this.lists.set(id, { id, levels });
      const link = val(a, 'w:numStyleLink');
      if (link) linked.push([id, link]);
    }
    for (const n of childrenOf(numbering, 'w:num')) {
      const starts = new Map<number, number>();
      const own = new Map<number, Level>();
      for (const o of childrenOf(n, 'w:lvlOverride')) {
        const at = count(o.attrs['w:ilvl'], 0);
        const start = val(o, 'w:startOverride');
        if (start !== undefined) starts.set(at, count(start, 1));
        const l = child(o, 'w:lvl');
        if (l) own.set(at, levelOf(l));
      }
      this.nums.set(n.attrs['w:numId'] ?? '', { list: val(n, 'w:abstractNumId') ?? '', starts, own });
    }
    for (const [id, style] of linked) {
      const to = this.nums.get(styleList(style) ?? '')?.list;
      const list = to !== undefined ? this.lists.get(to) : undefined;
      if (list) this.lists.set(id, list);
    }
  }

  /** The level of a list that is given to paragraphs of a style. */
  levelFor(num: string, style: string): number | undefined {
    const n = this.nums.get(num);
    for (const [at, l] of this.lists.get(n?.list ?? '')?.levels ?? []) if (l.style === style) return at;
    return undefined;
  }

  /** The number of the next paragraph of a list, counted on. */
  next({ num, level }: NumberOf): Mark | undefined {
    const n = this.nums.get(num);
    const list = n && this.lists.get(n.list);
    if (!list) return undefined;
    const levelAt = (k: number) => n.own.get(k) ?? list.levels.get(k);
    const own = levelAt(level);
    if (!own) return undefined;
    if (own.format === 'bullet') return { bullet: level };
    // Lists of one kind count on through the file, unless one says where it starts.
    const counts = this.counts.get(list.id) ?? new Map<number, number>();
    this.counts.set(list.id, counts);
    if (!this.begun.has(num)) {
      this.begun.add(num);
      for (const at of n.starts.keys()) counts.delete(at);
    }
    const startOf = (k: number) => n.starts.get(k) ?? levelAt(k)?.start ?? 1;
    const before = counts.get(level);
    counts.set(level, before === undefined ? startOf(level) : before + 1);
    for (const k of [...counts.keys()]) {
      if (k <= level) continue;
      const restart = levelAt(k)?.restart;
      if (restart === undefined || (restart > 0 && level < restart)) counts.delete(k);
    }
    const number = own.text.replace(/%(\d)/g, (_m, d: string) => {
      const k = Number(d) - 1;
      return numberIn(own.legal ? 'decimal' : (levelAt(k)?.format ?? 'decimal'), counts.get(k) ?? startOf(k));
    });
    return number.trim() ? { number: number.trim(), joined: own.joined } : undefined;
  }
}

function levelOf(l: XmlElement): Level {
  const restart = val(l, 'w:lvlRestart');
  const legal = child(l, 'w:isLgl');
  return {
    start: count(val(l, 'w:start'), 0),
    format: val(l, 'w:numFmt') ?? 'decimal',
    text: val(l, 'w:lvlText') ?? '',
    ...(restart !== undefined ? { restart: Number(restart) } : {}),
    legal: !!legal && !/^(?:0|false|off)$/.test(legal.attrs['w:val'] ?? ''),
    joined: val(l, 'w:suff') === 'nothing',
    ...(at(l, 'w:pStyle') ? { style: val(l, 'w:pStyle')! } : {}),
  };
}
