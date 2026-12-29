/**
 * Which figures of a table may be added up, and which come to nothing: the money of a ledger may, a balance beside it, the
 * readings of a meter and the lengths of bridges may not, and what came in is never added to what went out. Pure.
 */

import { namesMoney } from '../util/currency.ts';
import { addsUp, type Read } from './tally.ts';
import { isTime, type WholeTable } from './whole.ts';

export const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-4);

/** Whether figures only ever rise, or only ever fall: a meter's readings and what is left of a sum, never what was added to it. */
function onlyOneWay(v: number[]): boolean {
  const steps = v.slice(1).map((x, i) => Math.sign(x - v[i]!));
  return new Set(v).size > 2 && (steps.every((d) => d >= 0) || steps.every((d) => d <= 0));
}

/** Whether a column is what others come to so far: the balance beside what was paid in and out. */
export function runsOn(t: WholeTable, c: Read, others: Read[]): boolean {
  const beside = others.filter((o) => o !== c);
  if (!beside.length || t.rows.length < 3) return false;
  const at = (r: number, k: number) => (typeof t.rows[r]![k] === 'number' ? (t.rows[r]![k] as number) : 0);
  let steps = 0;
  let met = 0;
  for (let i = 1; i < t.rows.length; i++) {
    const step = Math.abs(at(i, c.at) - at(i - 1, c.at));
    if (!step) continue;
    steps++;
    // Listed the latest first, the step is the entry before.
    if (beside.some((o) => [i, i - 1].some((r) => near(Math.abs(at(r, o.at)), step)))) met++;
  }
  return steps > 1 && met * 5 >= steps * 4;
}

/** Entries of what came in and of what went out, by the words a ledger has for them. */
const CAME_IN =
  /^(?:수입|입금|수납|収入|入金|收入|in(?:come|flow)?|received|receipts?|credit|deposit|revenue|einnahmen?|eingang|gutschrift|recettes?|entrées?|crédit|ingresos?|entradas?|abono|entrat[ae]|receitas?|доходы?|приход|przych(?:ód|ody)|wpływy?|gelir|دخل|إيرادات?|הכנס(?:ה|ות)|รายรับ|आय)$/iu;
const WENT_OUT =
  /^(?:지출|출금|支出|出金|out(?:flow)?|expenses?|expenditure|paid|payments?|spent|debit|withdrawal|ausgaben?|ausgang|lastschrift|dépenses?|sorties?|débit|gastos?|salidas?|cargo|uscit[ae]|spes[ae]|despesas?|saídas?|расходы?|wydat(?:ek|ki)|rozch(?:ód|ody)|gider|مصروفات?|نفقات|הוצא(?:ה|ות)|รายจ่าย|व्यय)$/iu;
/** The column that says whether an entry came in or went out: its amounts are added up apart. */
export const wayColumn = (columns: Read[]): Read | undefined =>
  columns.find(
    (c) =>
      c.column.type === 'text' &&
      c.counts.length <= 4 &&
      c.counts.some(([v]) => CAME_IN.test(v.trim())) &&
      c.counts.some(([v]) => WENT_OUT.test(v.trim())),
  );

/** What a column of money is called, in the languages tables are read in (tally.ts). */
const MONEY =
  /(?:금액|비용|지출|수입|매출|대금|요금|지급액|집행액|경비|金額|金额|費用|费用|支出|収入|收入|amounts?|costs?|paid|payments?|spent|spending|expenses?|income|revenue|sales|betrag|kosten|ausgaben?|einnahmen?|umsatz|montant|coûts?|dépenses?|recettes?|importes?|costes?|gastos?|ingresos|importo|costo|spesa|spese|valor|custos?|despesas?|receitas?|сумма|расходы?|доходы?|стоимость|kwota|koszty?|wydatki|przychody?|tutar|gider|gelir|المبلغ|التكلفة|סכום|עלות|จำนวนเงิน|ค่าใช้จ่าย|राशि|खर्च)$/iu;
const isMoney = (c: Read): boolean =>
  !!c.column.cents || namesMoney(c.column.unit ?? '') || MONEY.test(c.name.replace(/\s*\([^)]*\)$/, ''));

/** A column that says when, though not to the day: "2025-01", "January", "1월". A year is as often when a thing was built. */
const isPeriod = (c: Read): boolean => c.counts.length > 0 && c.counts.every(([v]) => isTime(v) && !/^\d{4}$/.test(v));

/**
 * The amounts of a table shown whole that are told added up. Where its author did, all of them; else the money of a
 * ledger, whose rows are entries of a day each, called by what they were for. A page of a year's costs told the largest
 * payment and the least and not what the year had cost, for its sheet has no row of totals.
 */
export function toAddUp(t: WholeTable, columns: Read[], amounts: Read[]): Read[] {
  const all = amounts.filter(addsUp);
  if (t.totals.length) return all;
  const day = columns.some((c) => (c.is === 'day' || isPeriod(c)) && c.counts.length > 1 && !c.empty);
  if (!day || !columns.some((c) => c.column.type === 'text' && !isPeriod(c) && c.empty * 5 <= t.rows.length)) return [];
  const held = (c: Read) => t.rows.flatMap((r) => (typeof r[c.at] === 'number' ? [r[c.at] as number] : []));
  return all.filter((c) => isMoney(c) && !onlyOneWay(held(c)) && !runsOn(t, c, all));
}
