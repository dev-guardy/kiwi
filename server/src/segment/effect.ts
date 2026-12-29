/**
 * When an edition of a rule takes effect, as its own addendum says it.
 *
 * An issuing office's file lists every amendment at its top, each with the date it was issued, and says at its end, in
 * the addendum that came with each, when that one takes effect: "이 훈령은 발령한 날부터 시행한다", "공포 후 6개월이
 * 경과한 날부터", "2026년 1월 1일부터". Read by a model, the first date of the list, the day the rule was first made,
 * was taken for the day the present text took effect. The addendum of the present edition is found by its number and
 * its words are worked out here. Pure.
 */
import type { DocumentHeader } from './segmenter.ts';

/** A day in full, or with the century left out as old files write it: "2026. 1. 1.", "2026년 1월 1일", "'10. 12. 7.". */
const DAY = String.raw`(\d{4}|['’‘\`]\s*\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?`;
/** Making a rule known: a law is promulgated, an order is issued, a notice is given. */
const MADE = '(?:공\\s*포|발\\s*령|고\\s*시|공\\s*고|발\\s*포)';
const FROM = '(?:(?:로\\s*)?부터|로)';
/** "시행한다", and "적용한다" where an old addendum says that of the whole rule. */
const HOLDS = '(?:시행|적용)';
const ON = new RegExp(`${DAY}\\s*${FROM}\\s*(?:소급하여\\s*)?${HOLDS}`);
const AT_ONCE = new RegExp(`${MADE}\\s*(?:한|된|하는)?\\s*(?:날|즉시)\\s*(?:${FROM})?\\s*${HOLDS}`);
const AFTER = new RegExp(
  `${MADE}\\s*(?:한\\s*날(?:${FROM})?\\s*|일(?:${FROM})?\\s*)?후?\\s*(\\d{1,3}|[일이삼사오육칠팔구십]{1,2})\\s*(년|개월|월|일)\\s*(?:이|을)?\\s*(?:경과|지)(?:한|난)\\s*날\\s*${FROM}\\s*${HOLDS}`,
);
const NUMBERS: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 십: 10 };

const count = (s: string) => (/^\d+$/.test(s) ? Number(s) : [...s].reduce((n, c) => n + (NUMBERS[c] ?? 0), 0));

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

function real(year: string, m: string, d: string): string | undefined {
  const short = /^\D/.test(year) ? Number(year.replace(/\D/g, '')) : undefined;
  const y = short === undefined ? year : String(short >= 30 ? 1900 + short : 2000 + short);
  const out = iso(Number(y), Number(m), Number(d));
  return out === `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` ? out : undefined;
}

/**
 * The day on which a period after a date has gone by: the day it is counted from is left out, a period of months ends
 * on the day before the one of the same number (the last of the month where there is none), and the rule holds from
 * the day after. Six months after 4 February have gone by on 5 August.
 */
export function gone(from: string, n: number, unit: string): string | undefined {
  const [y, m, d] = from.split('-').map(Number) as [number, number, number];
  if (!y || !m || !d) return undefined;
  if (unit === '일') return iso(y, m, d + n + 1);
  const months = unit === '년' ? n * 12 : n;
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return iso(y, m + months, Math.min(d, last) + 1);
}

/** The day an addendum's rule takes effect, from its words and the day it was issued. The first it names: what follows a "다만" is an exception. */
export function effectOf(addendum: string, issued?: string): string | undefined {
  // What the addendum says of itself comes first; a law that amends others goes on for pages.
  const says = addendum.replace(/\s*\n\s*/g, ' ').slice(0, 400);
  const found = [ON, AT_ONCE, AFTER]
    .map((re) => ({ re, m: re.exec(says) }))
    .filter((x): x is { re: RegExp; m: RegExpExecArray } => !!x.m)
    .sort((a, b) => a.m.index - b.m.index)[0];
  if (!found) return undefined;
  const { re, m } = found;
  if (re === ON) return real(m[1]!, m[2]!, m[3]!);
  if (!issued) return undefined;
  return re === AT_ONCE ? issued : gone(issued, count(m[1]!), m[2]!);
}

/** The day an addendum was issued, as its own mark prints it: "부칙 <제3211호, 2026. 9. 17.>". */
export function issuedIn(label: string): string | undefined {
  const m = new RegExp(DAY).exec(label);
  return m ? real(m[1]!, m[2]!, m[3]!) : undefined;
}

/**
 * A title block kept from a reading that took an earlier entry of the list of amendments for the day the present
 * edition takes effect: the day its own addendum gives, or none. Any other date is left as it is.
 */
export function settleEffect(
  header: DocumentHeader,
  passages: Array<{ kind: string; label: string; text: string }>,
): DocumentHeader {
  const { effective_date: had, issued_date: issued, history } = header;
  const mistaken = !!had && !!issued && had < issued && !!history?.some((h) => h.date === had);
  if (had && !mistaken) return header;
  const { effective_date: _, ...rest } = header;
  const own = effectOfEdition(rest, passages);
  return own ? { ...rest, effective_date: own } : rest;
}

const digits = (no: string | undefined) => /(\d[\d-]*)/.exec(no ?? '')?.[1];

/**
 * The day the present edition takes effect: from the addendum that bears its number, or the day it was issued. A rule
 * that has only been made has one addendum, and it is that one. Nothing when none of them is this edition's: a file
 * whose last amendment brought no addendum along does not say.
 */
export function effectOfEdition(
  header: Pick<DocumentHeader, 'rule_no' | 'issued_date' | 'history'>,
  passages: Array<{ kind: string; label: string; text: string }>,
): string | undefined {
  // A long addendum is cut into parts, and the first of them says when it takes effect.
  const addenda = passages.filter((p) => p.kind === 'addendum' && !p.text.split('\n')[0]!.endsWith('(계속)'));
  const no = digits(header.rule_no);
  const marked = (p: { label: string; text: string }) => p.text.split('\n')[0] || p.label;
  const numbered = no ? addenda.filter((p) => new RegExp(`제\\s*${no}\\s*호`).test(marked(p))) : [];
  const dated = header.issued_date ? addenda.filter((p) => issuedIn(marked(p)) === header.issued_date) : [];
  const own =
    numbered.at(-1) ??
    dated.at(-1) ??
    (addenda.length === 1 && (header.history?.length ?? 1) <= 1 && !/\d/.test(addenda[0]!.label.replace(/^부칙 1$/, ''))
      ? addenda[0]
      : undefined);
  return own && effectOf(own.text, header.issued_date ?? issuedIn(marked(own)));
}
