/**
 * What was said, by whom: the minutes of a council, a hearing, an interview, a talk written down with a name before each turn.
 *
 * Such a text has no headings. Cut by its length alone, an answer of three pages was three passages of nobody's, or of
 * whoever spoke before; and the numbered items of a speech, or the list of the agenda at the top, were taken for its parts.
 * Here a long turn opens a passage that goes by its speaker, short turns that follow one another are kept together
 * under the names of those who speak in them, and the business the turns are about, printed between them, stands above.
 *
 * A form of writing is known by what repeats: lines that open with a name again and again, the same few names, in no
 * fixed order. Labels of a form ("성명: …", "소속: …") come round in one order, and are no speakers. Pure.
 */
import type { Line } from '../parse/types.ts';
import { estimateTokens } from '../util/text.ts';
import { opensItem } from './grammar.ts';

/** What a cut by form says of a line besides what the file does. */
export interface Cut {
  /** The name a passage goes by that opens at this heading, where it is not what the line says. */
  called?: string;
  /** No heading, whatever it looks like. */
  plain?: boolean;
  /** It opens a part as a numbered heading does, though its text begins on the same line (clauses.ts). */
  clause?: boolean;
  /** It belongs to the heading above it, and goes on with it into the passage of the next. */
  leads?: boolean;
}
export type CutLine = Line & Cut;

/** Turns a text has at the least, and how often a name opens one that is known to be a speaker's. */
const TURNS_LEAST = 8;
const NAME_AGAIN = 3;
/**
 * Of the lines that open as a turn does, those by a name that speaks again. In minutes, where a mark tells a speaker, a
 * member may rise once in a sitting and only the chair again and again.
 */
const BY_KNOWN = 0.6;
const BY_CHAIR = 0.25;
/** What people say is said in sentences, these many turns of it: the items of a plan are not. */
const IN_SENTENCES = 0.6;
const SENTENCE = /[\p{L}\d)”’"'][.!?。](?:\s|$)/u;
/** A turn this long, in tokens, is a passage of its own; shorter ones go together up to this many. */
const LONG_TURN = 170;
const TOGETHER = 650;
/** What leads up to a long turn goes with it up to this many tokens: the question it answers, the chair who calls on the speaker. */
const LEADS_UP = 280;
/** No more than this is a word in passing ("다음은 … 의원 나오셔서 발언해 주시기 바랍니다", "Thank you."): it names no passage. */
const ASIDE = 80;
/** Names a passage of several speakers goes by, at the most. */
const NAMES_MOST = 3;
/** The business printed between two turns takes this many lines at the most. */
const BUSINESS_MOST = 40;
const NAMED_BY = 120;

/** "○의장 가온별 …", "◯한누리 의원 …": a mark set against a title and a name, or a name and a title. */
const MARKED = /^[○◯◎●]([가-힣][가-힣·]{0,14}\s+[가-힣][가-힣·]{0,14})(?:\s+(.*))?$/;
/** What stands under such a mark after the last turn: "○출석의원(12인)", "○휴회결의". */
const ANNEXED = /^[○◯◎●■□◆【]\s?\S/;
/** The hour before a name: "[00:12:31]", "오후 2:10,", "2026. 5. 3. 14:05". */
const HOUR = String.raw`[[(]?(?:\d{4}\s?[-./년]\s?\d{1,2}\s?[-./월]\s?\d{1,2}\s?[일.]?,?\s*)?(?:오전|오후|AM|PM)?\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?(?:\s*[AaPp]\.?[Mm]\.?)?[\])]?`;
const WITH_HOUR = /\d{1,2}:\d{2}/;
const NAME = String.raw`(?!\p{Ll})\p{L}[\p{L}\p{N}.'’·&()-]*(?:\s[\p{L}\p{N}.'’·&()-]+){0,4}`;
/** "MR. HARBOUR: …", "사회자 : …", "[00:12:31] 가온별: …". */
const COLON = new RegExp(String.raw`^(?:${HOUR}\s*[,-]?\s*)?(${NAME})(?:\s?\([^)]{1,40}\))?\s?[:：]\s+(\S.*)$`, 'u');
/** "[가온별] [오후 2:10] …", "참석자 1  00:12": the name, then the hour, and the words after it or under it. */
const TIMED = new RegExp(String.raw`^\[?(${NAME})\]?\s+(?:${HOUR})(?:\s+(.*)|$)`, 'u');

/** "CHAIR HARBOUR. …", "MR. LAMPS.³ …": two words or more in capitals, and a dot. */
const CAPITALS = /^(\p{Lu}[\p{Lu}.'’-]*(?:\s\p{Lu}[\p{Lu}.'’-]*){1,4})\.[⁰¹²³⁴-⁹]*\s+(\S.*)$/u;
/** "THE COURT: …", "JUSTICE LAMPS: …": a name in capitals, as a warning in a manual has too. */
const CAPITALS_COLON = /^((?=.{4})\p{Lu}[\p{Lu}.'’-]*(?:\s\p{Lu}[\p{Lu}.'’-]*){0,4}):[⁰¹²³⁴-⁹]*\s+(\S.*)$/u;
/** Initials alone are nobody's name: a ruling breaks its lines before "U. S. 632, 644", and 75 of its 127 passages went by "U. S". */
const INITIALS = /^\p{Lu}(?:[.\s]+\p{Lu})*\.?$/u;

/** A line of nothing but a rule drawn with signs: "──────────", "==========". */
const RULE_LINE = /^([─━═―—–_=~*·•-])(?:\s?\1){9,}$/;
/** A rule with the day of a talk set in it ("------ 2026년 12월 9일 수요일 ------"), or the day alone on its line. */
const DAY = String.raw`(?:\d{4}\s?[-./년]\s?\d{1,2}\s?[-./월]\s?\d{1,2}\s?[일.]?|\p{L}{3,9}\.?,?\s(?:\p{L}{3,9}\.?\s)?\d{1,2},?\s\d{4})(?:,?\s?[(]?\p{L}{1,9}[)]?)?`;
const DAY_LINE = new RegExp(String.raw`^(?:[-─=*_]{3,}\s*)?(${DAY})(?:\s*[-─=*_]{3,})?$`, 'u');
export const isRuleLine = (text: string): boolean => RULE_LINE.test(text.trim());

/** The hour of the minutes alone on its line: "(14시55분)", "(10시10분 개의)", "(2:15 p.m.)". */
const CLOCK = /^[(（]\s*\d{1,2}\s*(?:시|:)\s*\d{0,2}\s*분?[^)）]{0,14}[)）]$/;
/** A piece of business: numbered ("3. 등대 보수의 건"), or under a mark that stands apart from it ("○ 자유발언"). */
const BUSINESS = /^(?:\d{1,3}\.\s*\S|[○◯◎●]\s+\S)/;

interface Turn {
  at: number;
  name: string;
  /** Where the next turn, or the business before it, begins. */
  end: number;
  size: number;
  /** Something is asked in it. */
  asks: boolean;
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The ways a turn opens. `marked`: the form alone tells a speaker, whoever speaks once. `own`: how much of the text from
 * the first of them on stands in the very paragraphs that open so, at the least. A label ("Source: …", "WARNING: …",
 * "자료: …") stands here and there in a text about something else; people's turns are the text.
 */
const FORMS: Array<{ opens: RegExp; marked?: boolean; own: number }> = [
  { opens: MARKED, marked: true, own: 0 },
  { opens: CAPITALS, marked: true, own: 0 },
  { opens: CAPITALS_COLON, marked: true, own: 0.25 },
  { opens: TIMED, own: 0.4 },
  { opens: COLON, own: 0.4 },
];

/** Whether names come round in one order, as the labels of a form or of an entry do: what follows each is always the same. */
function inOneOrder(names: string[]): boolean {
  const next = new Map<string, Map<string, number>>();
  for (let i = 1; i < names.length; i++) {
    const of = next.get(names[i - 1]!) ?? new Map<string, number>();
    of.set(names[i]!, (of.get(names[i]!) ?? 0) + 1);
    next.set(names[i - 1]!, of);
  }
  let usual = 0;
  for (const of of next.values()) usual += Math.max(...of.values());
  return usual >= (names.length - 1) * 0.9;
}

/** Two people or three who speak in turn come round in one order too: of what they say, this share asks something. */
const TALKERS_MOST = 3;
const ASKS_SHARE = 0.25;
/** What questions and their answers are marked with where they are printed as such (questions.ts): nobody's name. */
const ASKED_OR_ANSWERED = /^(?:Q(?:uestion)?|A(?:nswer)?|문|답|질문|답변|질의|회신|회답)\s?\d{0,3}$/i;

/** The parts of a book, which are named by one word and a number again in each of its volumes ("CHAPTER II. OF THE LAMPS"): nobody's name either. */
const PART_OF_BOOK =
  /^(?:book|volume|part|chapter|section|article|act|scene|letter|appendix|annex|schedule|table|figure|exhibit)\s(?:\d+|[IVXLC]+|\p{Lu})$/iu;

/** Whether turns that come round in one order are a talk of a few people, one asking and another answering. */
function inConversation(lines: Line[], by: ReadonlyMap<number, string>): boolean {
  if (new Set(by.values()).size > TALKERS_MOST) return false;
  const at = [...by.keys()].sort((a, b) => a - b);
  const asks = at.filter((from, k) =>
    lines.slice(from, at[k + 1] ?? from + 1).some((l) => /[?？]/.test(l.text)),
  ).length;
  return asks >= at.length * ASKS_SHARE;
}

/** Of these turns, those that hold a sentence: each goes on to where the next opens (`by`). */
function inSentences(lines: Line[], at: Iterable<number>, by: ReadonlyMap<number, string>): number {
  let n = 0;
  for (const from of at) {
    let i = from;
    do {
      if (SENTENCE.test(lines[i]!.text)) {
        n++;
        break;
      }
      i++;
    } while (i < lines.length && !by.has(i));
  }
  return n;
}

/** Whether the paragraphs that open with a name hold sentences, and this share of the text. */
function saysItself(lines: Line[], by: ReadonlyMap<number, string>, opens: RegExp, share: number): boolean {
  let own = 0;
  let sentences = 0;
  for (const from of by.keys()) {
    let end = from + 1;
    // A name with its hour alone on a line has what is said under it.
    const alone = !opens.exec(lines[from]!.text.trim())?.[2];
    while (end < lines.length && !by.has(end) && (alone || lines[end - 1]!.full)) end++;
    const said = lines.slice(from, end).map((l) => l.text.trim());
    own += said.reduce((n, t) => n + t.length, 0);
    if (said.some((t) => SENTENCE.test(t))) sentences++;
  }
  const all = lines.slice(Math.min(...by.keys())).reduce((n, l) => n + l.text.trim().length, 0);
  return sentences >= by.size * IN_SENTENCES && own >= all * share;
}

/** Where the turns of a text begin and whose they are, by the form most of its lines open in. */
function openings(lines: Line[]): Map<number, string> | undefined {
  for (const { opens, marked, own } of FORMS) {
    const by = new Map<number, string>();
    lines.forEach((l, i) => {
      const text = l.text.trim();
      const name = l.table || l.figure || (!marked && opensItem(text)) ? undefined : opens.exec(text)?.[1];
      const nobodys = (n: string) => [ASKED_OR_ANSWERED, PART_OF_BOOK, INITIALS].some((form) => form.test(n));
      if (name && !nobodys(tidy(name))) by.set(i, tidy(name));
    });
    if (by.size < TURNS_LEAST) continue;
    const times = new Map<string, number>();
    for (const n of by.values()) times.set(n, (times.get(n) ?? 0) + 1);
    // With the hour beside each name, a short meeting is told as well.
    const again = [...by.keys()].every((i) => WITH_HOUR.test(lines[i]!.text)) ? 2 : NAME_AGAIN;
    const known = [...times].filter(([, n]) => n >= again);
    if (times.size < 2 || known.length < (marked ? 1 : 2)) continue;
    if (known.reduce((n, [, k]) => n + k, 0) < by.size * (marked ? BY_CHAIR : BY_KNOWN)) continue;
    if (own ? !saysItself(lines, by, opens, own) : inSentences(lines, by.keys(), by) < by.size * IN_SENTENCES) continue;
    if (opens !== MARKED && inOneOrder([...by.values()]) && !inConversation(lines, by)) continue;
    // What follows the last sentence anybody says is lists set under the same mark: who was present, who voted for what.
    if (marked)
      for (const [i] of [...by].reverse())
        if (!inSentences(lines, [i], by)) by.delete(i);
        else break;
    // After a colon a name that never speaks again is as often the first words of a sentence ("한 가지 더: …").
    if (!marked) for (const [i, n] of by) if ((times.get(n) ?? 0) < 2) by.delete(i);
    return by;
  }
  return undefined;
}

/** The business printed between the turns: where each piece of it begins and ends. */
function businessOf(lines: Line[], opens: ReadonlyMap<number, string>, first: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const next = (i: number) => {
    let k = i;
    while (k < lines.length && !opens.has(k)) k++;
    return k;
  };
  for (let i = first; i < lines.length; i++) {
    if (opens.has(i)) continue;
    const t = lines[i]!.text.trim();
    if (DAY_LINE.test(t)) {
      out.push([i, i + 1]);
      continue;
    }
    // Under a rule drawn across the page, up to the next turn; or numbered lines right above a turn or its hour.
    if (isRuleLine(t)) {
      const end = next(i);
      const from = i + 1;
      if (end < lines.length && end > from && end - from <= BUSINESS_MOST && BUSINESS.test(lines[from]!.text.trim())) {
        out.push([from, end]);
        i = end - 1;
      }
      continue;
    }
    if (!BUSINESS.test(t) && !lines[i]!.heading) continue;
    let end = i + 1;
    while (end < lines.length && !opens.has(end) && BUSINESS.test(lines[end]!.text.trim())) end++;
    // The hour stands under it: items a speech ends in are followed by the next turn as well.
    const timed = CLOCK.test(lines[end]?.text.trim() ?? '');
    if (timed) end++;
    if (lines[i]!.heading || (timed && opens.has(end))) out.push([i, end]);
    i = end - 1;
  }
  return out;
}

/** What a piece of business goes by: its first item, or its first and last where it has several. */
function nameOfBusiness(lines: Line[]): string {
  const day = DAY_LINE.exec(tidy(lines[0]!.text))?.[1];
  if (day) return day;
  const items = lines.map((l) => tidy(l.text)).filter((t) => BUSINESS.test(t));
  const said = (items.length ? items : [tidy(lines[0]!.text)]).map((t) => t.replace(/^[○◯◎●]\s*/, ''));
  const whole = said.join(' / ');
  if (whole.length <= NAMED_BY) return whole;
  const ends = `${said[0]} … ${said.at(-1)}`;
  return said.length > 1 && ends.length <= NAMED_BY * 1.5 ? ends : said[0]!.slice(0, NAMED_BY * 1.5);
}

/**
 * The lines of a text of turns, with the passages they make opened at their first line (`heading`, `called`); undefined
 * for any other text. Nothing else in it is a heading, whatever number it opens with (`plain`).
 */
export function byTurns(lines: Line[]): CutLine[] | undefined {
  const opens = openings(lines);
  if (!opens) return undefined;
  const firstTurn = Math.min(...opens.keys());
  // The business the first turn is about stands above it.
  let first = firstTurn;
  for (let k = firstTurn - 1; k >= 0 && firstTurn - k <= BUSINESS_MOST; k--) {
    const text = lines[k]!.text.trim();
    const rule = isRuleLine(text);
    // Between two rules, the one below it is not where it begins.
    if (first < firstTurn && !(rule || BUSINESS.test(text) || CLOCK.test(text))) break;
    if (!rule && !DAY_LINE.test(text)) continue;
    first = k;
    if (!rule || BUSINESS.test(lines[k + 1]!.text.trim())) break;
  }
  const business = businessOf(lines, opens, first);
  const startsBusiness = new Map(business.map(([from, end]) => [from, end]));
  const turns: Turn[] = [];
  const at = [...opens.keys()].sort((a, b) => a - b);
  at.forEach((from, k) => {
    let end = at[k + 1] ?? lines.length;
    for (const [b] of business) if (b > from && b < end) end = b;
    const said = lines
      .slice(from, end)
      .map((l) => l.text)
      .filter((t) => !isRuleLine(t))
      .join('\n');
    turns.push({ at: from, name: opens.get(from)!, end, size: estimateTokens(said), asks: /[?？]/.test(said) });
  });

  // The sitting ends with its hour; what is printed after it is nobody's turn.
  const last = turns.at(-1)!;
  let closed = last.at + 1;
  while (closed < last.end && !CLOCK.test(lines[closed]!.text.trim())) closed++;
  if (closed + 1 < last.end) last.end = closed + 1;
  const annexed = last.end;

  const called = new Map<number, string>();
  const deep = Math.max(1, ...lines.map((l) => l.heading ?? 0));
  const sizeOf = (some: Turn[]) => some.reduce((n, t) => n + t.size, 0);
  const namesOf = (some: Turn[]) => {
    const names = [...new Set(some.map((t) => t.name))];
    return `${names.slice(0, NAMES_MOST).join(' · ')}${names.length > NAMES_MOST ? ' …' : ''}`;
  };
  let group: Turn[] = [];
  /** Whether a passage is open that a word of thanks may end. */
  let open = false;
  const close = () => {
    if (group.length && !(open && sizeOf(group) <= ASIDE)) called.set(group[0]!.at, namesOf(group));
    if (group.length) open = true;
    group = [];
  };
  turns.forEach((t, k) => {
    const before = turns[k - 1];
    if (before && before.end !== t.at) {
      close();
      open = false;
    }
    if (t.size < LONG_TURN) {
      if (sizeOf(group) + t.size > TOGETHER) close();
      group.push(t);
      return;
    }
    // The question goes with its answer, and the chair calling on a speaker with what is said.
    const lead: Turn[] = [];
    while (group.length && sizeOf(lead) + group.at(-1)!.size <= LEADS_UP) lead.unshift(group.pop()!);
    close();
    // An answer that takes several passages is the speaker's in each of them.
    const whole = sizeOf(lead) + t.size <= TOGETHER;
    const named = lead.filter((l) => l.size > ASIDE || (l.asks && l.size > ASIDE / 4));
    called.set((lead[0] ?? t).at, namesOf(whole ? [...named, t] : [t]));
    open = true;
  });
  close();

  const out: CutLine[] = [];
  let leads = 0;
  let parts = false;
  lines.forEach((l, i) => {
    if (isRuleLine(l.text) && !l.table && !l.figure) return;
    const end = startsBusiness.get(i);
    if (end !== undefined) {
      leads = end;
      out.push({ ...l, apart: true, heading: l.heading ?? 1, called: nameOfBusiness(lines.slice(i, end)) });
      return;
    }
    if (i < leads) {
      out.push({ ...l, apart: true, leads: true, plain: true });
      return;
    }
    const above = lines[i - 1]?.text.trim() ?? '';
    const apart = opens.has(i) || CLOCK.test(l.text.trim()) || CLOCK.test(above) || (parts && ANNEXED.test(above));
    if (i >= annexed && ANNEXED.test(l.text.trim()) && !l.table && !l.figure) {
      parts = true;
      out.push({
        ...l,
        apart: true,
        heading: 1,
        called: tidy(l.text)
          .replace(/^[○◯◎●■□◆]\s?/, '')
          .slice(0, NAMED_BY),
      });
      return;
    }
    const name = called.get(i);
    out.push({
      ...l,
      ...(name ? { heading: deep + 1, called: name } : { plain: true }),
      ...(apart ? { apart: true } : {}),
    });
  });
  return out;
}
