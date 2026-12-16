/**
 * The statements of a published page, as the checks read them: every line the writer wrote
 * (not the quoted sources the pipeline appends, nor the pointers to detail pages), with the
 * segments it cites. The units are the product's own (compile/markup.ts), so a check counts
 * what the writing step is meant to guarantee; the numbers in them are read independently here.
 */

import { withoutDetail } from '../../compile/detail.ts';
import { lineKey } from '../../compile/human.ts';
import { MARK, units } from '../../compile/markup.ts';
import { exempt } from '../../compile/write/lines.ts';
import { isQuoteHeading } from '../../content/index.ts';
import type { Revision } from './world.ts';

export interface Statement {
  line: number;
  text: string;
  /** The text without markup: citations, marks, embeds, emphasis. */
  plain: string;
  cites: string[];
  /** The heading the line stands under, for scope words written once above a section. */
  heading: string;
  /** For a row of a table, the table's header row: whose figures and of when each column holds ("| 항목 | 2026년 4월 보고서 | … |"). */
  header: string;
  /** Needs no citation by the writer's own rules (a label, a table header, a lead-in). */
  exempt: boolean;
  /** Written by a person; people's lines are theirs and are not held to the writer's rules. */
  human: boolean;
}

export const plainText = (s: string): string =>
  s
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(MARK, '')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|?\s*:?-{2,}[\s|:-]*$/;

/** The header row of the table line `n` is a row of, as plain text; '' when it is not a row under a header. */
export function tableHeaderOf(lines: string[], n: number): string {
  if (!ROW.test(lines[n] ?? '') || RULE.test(lines[n] ?? '')) return '';
  let top = n;
  while (top > 0 && ROW.test(lines[top - 1]!)) top--;
  return top < n && RULE.test(lines[top + 1] ?? '') && top + 1 !== n ? plainText(lines[top]!) : '';
}

/** What is written once above a line and reads with it: its heading, and the header of its table. */
export const contextOf = (s: Pick<Statement, 'heading' | 'header'>): string =>
  [s.heading, s.header].filter(Boolean).join('\n');

export function statements(r: Pick<Revision, 'body' | 'summary' | 'meta'>, withLead = true): Statement[] {
  const lines = r.body.split('\n');
  const quoteAt = lines.findIndex(isQuoteHeading);
  const written = withoutDetail((quoteAt < 0 ? lines : lines.slice(0, quoteAt)).join('\n'));
  const writtenLines = written.split('\n');
  const human = new Set(((r.meta?.human as { lines?: Array<{ h: string }> } | undefined)?.lines ?? []).map((l) => l.h));
  const headingAt = (n: number) => {
    for (let i = n; i >= 0; i--) {
      const m = /^#{1,6}\s+(.*)$/.exec(writtenLines[i] ?? '');
      if (m) return plainText(m[1]!);
    }
    return '';
  };
  const out: Statement[] = [];
  if (withLead && r.summary.trim()) {
    out.push({
      line: -1,
      text: r.summary,
      plain: plainText(r.summary),
      cites: [...r.summary.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!),
      heading: '',
      header: '',
      exempt: false,
      human: false,
    });
  }
  for (const u of units(written)) {
    out.push({
      line: u.line,
      text: u.text,
      plain: plainText(u.text),
      cites: u.cites,
      heading: headingAt(u.line),
      header: tableHeaderOf(writtenLines, u.line),
      exempt: exempt(u.text, writtenLines[u.line + 1]),
      human: human.has(lineKey(u.text)),
    });
  }
  return out;
}

/**
 * The numbers in a text that a reader would rely on. Each is kept as written (without
 * thousands separators) and as its significant digits, so that a conversion of units stays
 * recognisable: "KRW 182.4 billion" and "1,824억 원" share 1824. Single digits are left out:
 * list numbers, article numbers and days of the month match almost anything and prove nothing.
 */
export interface Quantity {
  raw: string;
  exact: string;
  digits: string;
}

export function numbersIn(text: string): Quantity[] {
  const cleaned = plainText(text)
    // A clause reference points elsewhere; it is not a quantity.
    .replace(/제?\s*\d+\s*(?:조(?:의\s*\d+)?|항|호)/g, ' ')
    .replace(/\b(?:section|article|chapter|appendix|table|figure)\s+\d+(?:\.\d+)*/gi, ' ');
  const out: Quantity[] = [];
  for (const m of cleaned.matchAll(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?![\d])/g)) {
    // "01" in an ISO date is the 1 a source writes as "1.".
    const whole = m[1]!.replace(/,/g, '').replace(/^0+(?=\d)/, '');
    if (!m[2] && whole.length === 1) continue;
    out.push(quantity(m[0], whole, m[2]));
  }
  return out;
}

function quantity(raw: string, whole: string, decimals: string | undefined): Quantity {
  const dec = (decimals ?? '').replace(/0+$/, '');
  return { raw, exact: dec ? `${whole}.${dec}` : whole, digits: significant(whole + (decimals ?? '')) };
}

const significant = (d: string): string => d.replace(/^0+/, '').replace(/0+$/, '') || '0';

export interface SourceNumbers {
  exact: Set<string>;
  digits: Set<string>;
}

export function sourceNumbers(texts: string[]): SourceNumbers {
  const out: SourceNumbers = { exact: new Set(), digits: new Set() };
  for (const t of texts)
    for (const m of t.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/g)) {
      const q = quantity(m[0], m[1]!.replace(/,/g, '').replace(/^0+(?=\d)/, ''), m[2]);
      out.exact.add(q.exact);
      out.digits.add(q.digits);
    }
  return out;
}

/**
 * A number is supported when the source has it as written, or, for three significant digits
 * or more, with the same digits at another scale (a unit converted). Two digits at another
 * scale (120 and 12) are too likely to meet by chance to count.
 */
export const supported = (q: Quantity, src: SourceNumbers): boolean =>
  src.exact.has(q.exact) || (q.digits.length >= 3 && src.digits.has(q.digits));
