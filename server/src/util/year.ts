/** A year as people write one: in full ("2023년 상반기 채용") or by its last two figures ("23.3.1", "'23", "23년 입사"). */
const YEAR = /(?<!\d)((?:19|20)\d{2})(?!\d)|(?<!\d)(\d{2})(?=\s*년|[./-]\d{1,2}(?!\d))|['’](\d{2})(?!\d)/;

export function yearIn(text: unknown): number | null {
  const m = YEAR.exec(String(text ?? ''));
  if (!m) return null;
  if (m[1]) return Number(m[1]);
  const short = Number(m[2] ?? m[3]);
  // "23" is of this century and "87" of the last: nobody writes of a year far ahead.
  return short > (new Date().getFullYear() % 100) + 10 ? 1900 + short : 2000 + short;
}
