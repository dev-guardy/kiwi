/**
 * Items of a list that look like headings: "1. 해가 진 뒤 30분", "2. 안개가 낀 날" under "2.3 등대를 켜는 때".
 *
 * Where the parts of a text are numbered "2.3", "2.3.1", a line numbered "1." is most often an item of a list inside
 * one. Taken for a heading, the last short item of the list named every passage up to the next section. The items of a
 * list follow one another; under each heading of a part there is text. So do three lines or more numbered in a row with
 * nothing between them ("1. 일시", "2. 장소", "3. 준비물"), whatever numbers the parts have: the last of them named the
 * text under the list; and so do those a sentence announces ("다음 각 호의 어느 하나에 해당하는 자는 …"), with what is
 * listed inside them. Pure.
 */

interface Said {
  text: string;
  table?: boolean;
  figure?: unknown;
}

const ITEM = /^(\d{1,2})\.(?!\d)\s*\S/;
const DECIMAL = /^(\d{1,2})(?:\.\d{1,2}){1,3}\.?\s+\p{L}/u;
/** A section's heading is no longer than this. */
const HEADING_MOST = 80;
/** Lines numbered one after the other with nothing between them, this many: a list, wherever it stands. */
const IN_A_ROW = 3;
/** What says that a list follows: "다음 각 호의 어느 하나에 해당하는 자", "at one of the following times:". */
const ANNOUNCES = /(?:다음|아래)(?:의)?\s*각\s*(?:호|목|사항)|[:：]\s*$/;
/** What stands between two items of such a list: an item put in later ("6의2."), or one of a list inside it. */
const INSIDE = /^(?:\d{1,2}의\d{1,2}\.|[가-하][.)](?![가-힣])|\(?\d{1,2}\)|[-–·※*]\s?\S)/;

/** The paragraphs that open with "N." and are items of a list. */
export function listItems<T extends Said>(paras: readonly T[]): Set<T> {
  const out = new Set<T>();
  const said = paras.filter((p) => !p.figure && !p.table);
  const item = (p: T | undefined) => {
    const m = p && ITEM.exec(p.text);
    return m ? Number(m[1]) : undefined;
  };
  const chapterOf = (p: T | undefined) => {
    const m = p && p.text.length <= HEADING_MOST && DECIMAL.exec(p.text);
    return m ? Number(m[1]) : undefined;
  };
  /** The items gathered since the last section's heading, in runs that count up from 1. */
  let run: number[] = [];
  const settle = () => {
    if (run.length) {
      const next = run.filter((at) => item(said[at + 1]) === item(said[at])! + 1).length;
      // A list: its items follow one another, or it does not begin at 1. A single "1." has text under it or is one.
      if (item(said[run[0]!]) !== 1 || run.length === 1 || next * 2 >= run.length - 1)
        for (const at of run) out.add(said[at]!);
    }
    run = [];
  };
  // A table or a picture between two of them is what the first of them heads.
  const alone = (p: T | undefined) => (p && !p.table && !p.figure ? item(p) : undefined);
  for (let from = 0; from < paras.length; from++) {
    const first = alone(paras[from]);
    if (first === undefined || out.has(paras[from]!)) continue;
    const above = paras[from - 1];
    const announced = first === 1 && !!above && !above.table && !above.figure && ANNOUNCES.test(above.text);
    let inARow = 1;
    while (alone(paras[from + inARow]) === first + inARow) inARow++;
    if (!announced && inARow < IN_A_ROW) continue;
    const run = [paras[from]!];
    for (let k = from + 1; k < paras.length; k++) {
      const p = paras[k]!;
      if (alone(p) === first + run.length) run.push(p);
      else if (p.table || p.figure || !INSIDE.test(p.text)) break;
    }
    if (run.length > 1) for (const p of run) out.add(p);
  }
  let chapter: number | undefined;
  for (const [at, p] of said.entries()) {
    const section = chapterOf(p);
    if (section !== undefined) {
      settle();
      chapter = section;
      continue;
    }
    const n = item(p);
    if (n === undefined || chapter === undefined) continue;
    // The next chapter: "2. 맺음말" after "1.4", or "1. …" where "1.1" comes under it, as in the next part of a book.
    const inTurn = run.length > 0 && n === item(said[run.at(-1)!])! + 1;
    const under = said.slice(at + 1, at + 40).find((q) => chapterOf(q) !== undefined || item(q) !== undefined);
    const opens = !!under && new RegExp(`^${n}\\.1(?!\\d)`).test(under.text);
    if (opens || (!inTurn && n === chapter + 1 && item(said[at + 1]) !== n + 1)) {
      settle();
      chapter = undefined;
      continue;
    }
    if (!inTurn) settle();
    run.push(at);
    // A sentence that goes on in the next line heads nothing: "1. On quays used by ships" / "of more than …".
    if (/[a-z,]$/.test(p.text) && /^[a-z]/.test(said[at + 1]?.text ?? '')) out.add(p);
  }
  settle();
  return out;
}
