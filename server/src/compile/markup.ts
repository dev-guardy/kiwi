/**
 * The article text format, and the deterministic checks applied to it.
 *
 * Stored article bodies are Markdown with these additions:
 *   [@seg_xxx]        a citation of one source segment
 *   {{원문:seg_xxx}}   the verbatim text of a segment, inserted when the page is shown
 *   [[제목]] / [[제목|표시]]   a link to another article
 *   {{개정:am_xxx}}    at the end of a line: the line was reworded because its source was amended
 *   {{신설:am_xxx}}    at the end of a line: the line was added because a source was added
 *   {{삭제:am_xxx}}    alone on a line: a line stood here until its source was repealed
 * The last three point into the revision's list of amendments, which holds the date,
 * the clause and the earlier wording. They are written by the pipeline, never by a model.
 *
 * The writer model never sees segment ids. It cites by the local numbers it was
 * given ([S3]); those are mapped here, and anything that does not map is removed.
 * Source wording is never retyped by a model: when exact wording matters the
 * writer places {{원문:S3}} and the text is filled in from the database. These marks are
 * syntax and are stored the same in every content language; only the form a model is shown
 * and writes ({{source:S3}} in English) follows the language pages are written in.
 */

import { isNothing, LOCAL_CALC, LOCAL_EMBED, STRAY_EMBED, words } from '../content/index.ts';
import { PICTURE } from '../parse/cell-pictures.ts';
import { aside, fencesOf } from '../util/code.ts';
import { withParticle } from '../util/hangul.ts';
import { withPoints } from '../util/notation.ts';
import { rejoined } from '../util/stops.ts';
import { asPageTitle } from '../util/text.ts';

export interface ParsedArticle {
  title: string;
  aliases: string[];
  summary: string;
  questions: string[];
  categories: string[];
  body: string;
}

function tag(text: string, name: string): string | undefined {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(text);
  return m?.[1]?.trim();
}

const list = (s: string | undefined) =>
  (s ?? '')
    .split(/\s*[|\n]\s*/)
    // A list marker in front ("- ", "1. ", "2) ") goes; a number the item itself begins with ("2026년 업무계획", "5급 충원") stays.
    .map((x) => x.replace(/^\s*(?:[-*•]\s+|\d{1,2}[.)]\s+)/, '').trim())
    .filter((x) => x && !isNothing(x));

/** Read the tagged reply of the writer. Throws when a required part is missing. */
export function parseArticle(reply: string): ParsedArticle {
  const title = tag(reply, 'title');
  let body = tag(reply, 'body');
  if (body === undefined) {
    // Tolerate a reply cut off before the closing tag.
    const open = /<body>/i.exec(reply);
    if (open)
      body = reply
        .slice(open.index + open[0].length)
        .replace(/<\/?article>\s*$/i, '')
        .trim();
  }
  const summary = tag(reply, 'summary');
  if (!title) throw new Error('writer reply has no <title>');
  if (!body || body.length < 40) throw new Error('writer reply has no usable <body>');
  if (!summary) throw new Error('writer reply has no <summary>');
  return {
    title: title.replace(/\s+/g, ' '),
    aliases: list(tag(reply, 'aliases')).slice(0, 12),
    summary: summary.replace(/\s+/g, ' '),
    questions: list(tag(reply, 'questions')).slice(0, 8),
    categories: list(tag(reply, 'categories')).map(asPageTitle).slice(0, 6),
    body: body.replace(/\r/g, ''),
  };
}

/**
 * The name of the verbatim-source token as it is stored. Syntax, not a word: it is the same
 * in every content language, so that a page reads the same whichever language wrote it. A
 * model or a person may also spell it in their own language; see LOCAL_EMBED.
 */
export const EMBED = '원문';

/**
 * A citation as a writer numbers it: one ("[S3]"), a list ("[S1, S2]", "[S1,2]") or a range ("[S8–S10]", "[S8-10]").
 * A writer may also narrow it to a part of the passage ("[S6:1]", "[S2②]", "[S5:①~②]", "[S1 서문]"): the part is its
 * own note, the passage is what is cited.
 */
const LOCAL_CITE = /\[S\d+[^\][\n]{0,40}\]/g;
/** One part of a citation: a passage, or a range of them, then whatever part of it the writer named. */
const CITED_PART = /^S?(\d+)(?:\s*[–—~-]\s*S?(\d+)(?![:：\d]))?/i;
/** The numbers a citation names, a range written out (a short one only: a long one is a mistake, not a citation). */
export function citedNumbers(cite: string): number[] {
  const out: number[] = [];
  for (const part of cite.slice(1, -1).split(/\s*[,，]\s*/)) {
    const m = CITED_PART.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] === undefined ? undefined : Number(m[2]);
    if (b !== undefined && b > a && b - a <= 5) for (let k = a; k <= b; k++) out.push(k);
    else out.push(a);
  }
  return out;
}
/**
 * Where a citation that could not be resolved stood: taken out with the space before it, so no gap is left. A
 * character of its own (the editor's notation keeps escaped brackets as \u0000…\u0001 through this: api/edit.ts).
 */
const GONE = '\u001f';

/**
 * Sentences a writer wrote about its own work rather than the subject: a copy of the caution a
 * passage came with ("(주의: 이 조각은 …", "(Caution: this passage …"), or passages named by their
 * labels as words ("원문의 S2, S3 조각은 …", "passages S2 and S5 …"). Both exist only in the
 * prompt, so a page that shows them is showing the reader the machinery. Such a sentence is
 * dropped whole; a line left with nothing in it goes with it. A label in a citation ([S3]) is not
 * one of them, and neither is a caution about the subject ("(주의: 2025년 개정 전 기준)").
 */
const CAUTION_COPY = /\((?:주의\s*[:：]\s*(?:이\s*)?조각|caution\s*[:：]\s*(?:this|the)\s+passage)/i;
const NAMED_PASSAGE =
  /(?<![[\w,，])S\d{1,3}(?:\s*(?:[,，·]|와|과|및|and)\s*S\d{1,3})*\s*(?:번\s*)?(?:조각|passages?\b)|(?:조각|passages?)\s+S\d{1,3}(?![\w\]])/i;

/**
 * A parenthesis that says no more than that the line was put together from its sources:
 * "(위키 정리: [S1], [S2]의 내용을 종합함)", "(Wiki summary: combines [S1] and [S2])". Its
 * citations stay where it was, after what they support; its words go. A parenthesis that says
 * anything besides is the writer's to keep. Citations are matched as the writer numbers them and
 * as they are stored, so text already published can be read the same way.
 */
const NOTE = /[ \t]*\(([^()\n]*)\)/g;
const NOTE_CITE = /\[(?:S\d{1,3}(?:\s*[,，]\s*S?\d{1,3})*|@[a-z0-9_]+)\]/gi;
const NOTE_SAYS = /정리|종합|summar|synthes|combin/i;
const NOTE_WORDS =
  /위키|wiki|AI|정리(?:함|했음|했다|한 것)?|종합(?:함|했음|했다|한 것|하였음)?|내용을|내용|출처|자료|여러|모두|함께|의|을|를|와|과|및|등|summary|summari[sz](?:ed|es|ing)|synthesis|synthesi[sz](?:ed|es|ing)|combin(?:ed|es|ing)|contents?|sources?|of|from|and|the|[\s,，、·:：;.]/giu;

const dropSynthesisNotes = (line: string): string =>
  line.replace(NOTE, (whole, inside: string) => {
    const cites = inside.match(NOTE_CITE);
    if (!cites || !NOTE_SAYS.test(inside)) return whole;
    return inside.replace(NOTE_CITE, '').replace(NOTE_WORDS, '') === '' ? cites.join('') : whole;
  });

export function dropProcessTalk(text: string): { text: string; dropped: number } {
  let dropped = 0;
  // A note on how the line was put together loses nothing the page says: it is not counted.
  const lines = text.split('\n').flatMap((raw) => {
    const line = dropSynthesisNotes(raw);
    if (!CAUTION_COPY.test(line) && !NAMED_PASSAGE.test(line)) return [line];
    const lead = /^\s*(?:[-*+]\s+|\d+[.)]\s+|\|)?/.exec(line)?.[0] ?? '';
    const kept = line
      .slice(lead.length)
      // A sentence ends at its stop, with the citations that follow it.
      .split(/(?<=[.!?。](?:\[[^\]\n]*\])*)\s+/)
      .filter((sentence) => {
        const talk = CAUTION_COPY.test(sentence) || NAMED_PASSAGE.test(sentence);
        if (talk) dropped++;
        return !talk;
      })
      .join(' ')
      .trim();
    return kept ? [`${lead}${kept}`] : [];
  });
  return { text: lines.join('\n'), dropped };
}

/**
 * [S3], [S3, S5] → [@id]…; unknown numbers are dropped, and so is what a model said of its own
 * work (dropProcessTalk). A person's words are theirs: `by: 'person'` keeps them as written.
 * Returns the ids used.
 */
export function resolveCitations(
  written: string,
  idOf: (n: number) => string | undefined,
  by: 'model' | 'person' = 'model',
): { text: string; used: string[]; dropped: number } {
  const used: string[] = [];
  // What the writer said of its own work goes before anything is resolved.
  const { text, dropped: talk } = by === 'model' ? dropProcessTalk(written) : { text: written, dropped: 0 };
  let dropped = talk;
  const one = (n: number) => {
    const id = idOf(n);
    if (!id) {
      dropped++;
      return '';
    }
    used.push(id);
    return `[@${id}]`;
  };
  let out = text
    .replace(LOCAL_CITE, (m) => citedNumbers(m).map(one).join('') || GONE)
    // "report [S9] states" with S9 unknown is "report states", and "12,000 [S9]." is "12,000.".
    .replace(/[ \t]*\u001f+/g, '');
  out = out.replace(LOCAL_EMBED, (_, n: string) => {
    const id = idOf(Number(n));
    if (!id) {
      dropped++;
      return '';
    }
    used.push(id);
    return `{{${EMBED}:${id}}}`;
  });
  // A token that names no source the writing was given is left out, not shown as written.
  out = out.replace(STRAY_EMBED, () => {
    dropped++;
    return '';
  });
  // A computed value's formula is stored in one spelling whatever the language (compile/numbers.ts).
  out = out.replace(LOCAL_CALC, (_, formula: string) => `{{계산:${formula}}}`);
  // A leftover bare "S12" style reference means the model cited outside the format.
  out = out.replace(/\[(?:출처|근거|sources?|refs?)\s*[:：]?\s*S?\d+\]/gi, () => {
    dropped++;
    return '';
  });
  if (by === 'model') out = citedOnce(out);
  return { text: out, used: [...new Set(used)], dropped };
}

const CITED_TWICE = /((?:\[@[a-z0-9_]+\])+)([.!?。？！])((?:[ \t]*\[@[a-z0-9_]+\])+)(?=\s|$)/g;

/**
 * A sentence cited before its full stop and again after it ("…[@a].[@a][@b]"), as a model writes when it adds a line's
 * citations to a line that has them, is cited once, before the stop, by every passage it named.
 */
const citedOnce = (text: string): string =>
  text.replace(
    CITED_TWICE,
    (_, before: string, stop: string, after: string) =>
      `${[...new Set(`${before}${after}`.match(/\[@[a-z0-9_]+\]/g))].join('')}${stop}`,
  );

/** Back to local numbers and to marks named in the content language, for whoever writes on from it: a model or a person. */
export function localizeCitations(text: string, numberOf: (id: string) => number | undefined): string {
  return text
    .replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) => {
      const n = numberOf(id);
      return n ? `[S${n}]` : '';
    })
    .replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (_, id: string) => {
      const n = numberOf(id);
      return n ? `{{${words.embed}:S${n}}}` : '';
    })
    .replace(/\{\{계산:([^{}]*)\}\}/g, (_, formula: string) => `{{${words.calc}:${formula}}}`);
}

const CITED = /\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g;
export const citedIds = (text: string): string[] => [...new Set([...text.matchAll(CITED)].map((m) => (m[1] ?? m[2])!))];

/**
 * A page's text citing each passage in `moved` (an id it cites, and the id of the passage that holds its text now) as
 * the passage now, as the page is shown (ingest/successors.ts). Two marks that come to name one passage side by side
 * are one. Pure.
 */
export function citingNow(text: string, moved: ReadonlyMap<string, string>): string {
  if (moved.size === 0) return text;
  return text
    .replace(/\[@([a-z0-9_]+)\]/g, (m, id: string) => (moved.has(id) ? `[@${moved.get(id)}]` : m))
    .replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (m, id: string) => (moved.has(id) ? `{{원문:${moved.get(id)}}}` : m))
    .replace(/(\[@[a-z0-9_]+\])(?:\1)+/g, '$1');
}

/**
 * A page's text citing passages that were cut in several when their file was read again (ingest/successors.ts, partsNow)
 * as the parts now: `partOf` names the part that holds what a stretch of text says, or, asked of no text, the part an
 * embedded passage is embedded as. Where it names none, the citation stays. Pure.
 */
export function citingParts(text: string, partOf: (id: string, said?: string) => string | undefined): string {
  const embeds = text.replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (_, id: string) => `{{원문:${partOf(id) ?? id}}}`);
  return embeds
    .split('\n')
    .map((line) => {
      let from = 0;
      return line.replace(/(?:\[@[a-z0-9_]+\])+/g, (marks, at: number) => {
        const said = stripMarks(line.slice(from, at));
        from = at + marks.length;
        return marks
          .replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) => `[@${partOf(id, said) ?? id}]`)
          .replace(/(\[@[a-z0-9_]+\])(?:\1)+/g, '$1');
      });
    })
    .join('\n');
}

const CITATIONS = String.raw`(?:\[@[a-z0-9_]+\])+`;
/** Words after which a citation can only be standing for a name: "according to [3]", "as [3] notes", "while [3] stresses", "source [3] lists". */
const BEFORE_A_NAME = [
  'according to',
  'as',
  'in',
  'by',
  'from',
  'per',
  'while',
  'whereas',
  'but',
  'and',
  'that',
  'than',
  'unlike',
  'both',
  'with',
  'source',
  'sources',
  'passage',
  'document',
  'article',
  'report',
]
  .map((w) => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`)
  .join('|');
/** Korean particles and phrases that attach to a noun: a citation with one behind it is being used as that noun. */
const KO_PARTICLE = String.raw`(?:은|는|이|가|을|를|의|와|과|도|만|에서는|에서|에는|에|에 따르면|에 의하면|으로|로)(?=[\s,])`;
/** Each matches the citation itself. */
const AS_WORD = [
  // At the start of a line or a sentence, with the sentence going on in small letters: "[3] focuses on …".
  new RegExp(String.raw`(?<=^(?:\s*(?:[-*+]|\d{1,2}[.)])\s+)?|[.!?。]\s+|[:;]\s+)${CITATIONS}(?=\s+\p{Ll})`, 'u'),
  // After a word that takes a name: "according to [3]", "while [3] emphasises".
  new RegExp(String.raw`(?<=(?:^|[\s(,])(?:${BEFORE_A_NAME})\s+)${CITATIONS}(?=\s+\p{Ll}|\s*[,.;:)])`, 'u'),
  // With a particle behind it and no word before it: "[3]은 …", "[3]에 따르면 …". Straight after a word the citation
  // is that word's mark and the particle is the word's: "자료[3]에 따르면", "대장[3]과 위[4]" read whole without it.
  new RegExp(String.raw`(?<=^|[\s(“‘"'])${CITATIONS}(?=${KO_PARTICLE})`, 'u'),
];

/**
 * Whether a citation stands where a word of the sentence should be: "[@a] focuses on design, while [@b] stresses
 * decisions", "according to [@a]", "[@a]에 따르면". A citation is a mark after what it supports. Shown to a reader it
 * is a small number, and taken out for the search index and for an assistant (search/indexer.ts, plainText) it
 * leaves a sentence with no subject. Table rows are not read: a cell may hold nothing but its citation. Pure.
 */
export function citationAsWord(line: string): boolean {
  if (/^\s*\|/.test(line)) return false;
  return AS_WORD.some((re) => re.test(line));
}

/** The particles that go by how the word before them ends, each in its two forms. */
const PAIRED = [
  ['은', '는'],
  ['이', '가'],
  ['을', '를'],
  ['과', '와'],
  ['으로', '로'],
] as const;

/**
 * A line in which a citation standing as a word has the name of its source before it: "[@a]은 …" is "「당직 지침」[@a]은 …".
 * The verifier is asked to put such a line right, and often leaves it as it is. A sentence whose source has no
 * name to give (`nameOf`), or that sets two passages of one source against each other by their numbers alone, says nothing
 * to a reader and goes; null when nothing is left. Pure.
 */
export function namingCited(line: string, nameOf: (id: string) => string | null): string | null {
  if (!citationAsWord(line)) return line;
  const lead = /^\s*(?:[-*+]\s+|\d{1,2}[.)]\s+)?/.exec(line)![0];
  const kept = sentencesOf(line.slice(lead.length)).flatMap((sentence) => {
    if (!citationAsWord(sentence)) return [sentence];
    const said: Array<string | null> = [];
    let out = sentence;
    for (const re of AS_WORD)
      out = out.replace(new RegExp(re.source, 'gu'), (cites) => {
        const names = [...new Set(citedIds(cites).map(nameOf))];
        said.push(...names);
        return `${names.join(', ')}${cites}`;
      });
    if (said.includes(null) || new Set(said).size < said.length) return [];
    // The particle was chosen for the number that stood there.
    for (const [closed, open] of PAIRED)
      out = out.replace(
        new RegExp(String.raw`(\S+?)(${CITATIONS})(?:${closed}|${open})(?=[\s,])`, 'gu'),
        (whole, word: string, cites: string) =>
          said.some((name) => name && word.endsWith(name.split(' ').at(-1)!))
            ? `${word}${cites}${withParticle(word, closed, open).slice(word.length)}`
            : whole,
      );
    return [out];
  });
  return kept.length ? `${lead}${kept.join(' ')}` : null;
}

/** A passage's label as a word or in round brackets, where a citation is written in square ones: "S2는 …", "조직도(S2)", "S1 says". */
const LABEL_AS_WORD = new RegExp(
  String.raw`\((S\d{1,3}(?:\s*[,，]\s*S\d{1,3})*)\)|(?<![\p{L}\p{N}[(@{:/_.-])(S\d{1,3})(?=${KO_PARTICLE}|\s+\p{Ll}|\s*[,，·]\s*S\d|[)\s]*$)`,
  'gmu',
);

/** A label with what it stands for in brackets after it, as a verifier is asked to say whose passage it is: "S2(2020년 답변)는 …". */
const LABEL_WITH_NAME = new RegExp(
  String.raw`(?<![\p{L}\p{N}[(@{:/_.-])(S\d{1,3})\s?\(([^()\n]{2,80})\)(${KO_PARTICLE})?`,
  'gu',
);
/** The label of a line a verifier was shown, at the head of the line it gave back. */
const LINE_LABEL = /^(\s*(?:[-*+]\s+)?)(L\d{1,3}):\s+/gm;

/**
 * What a model wrote from passages shown to it as S1, S2 …, with its citations resolved. A label it wrote without its
 * brackets ("S1은 대상을 정하고, S2는 절차를 정한다") is a citation all the same, and is made one: the verifier then has it said
 * in words whose passage it is, as it does wherever a citation stands as a word (citationAsWord), and no reader meets a
 * number that means nothing to them. A name the passages have themselves ("S3", a storage service) is that name. Pure.
 */
export function resolveIn(
  written: string,
  ev: ReadonlyArray<{ id: string; text: string }>,
): ReturnType<typeof resolveCitations> {
  const inPassages = (l: string) =>
    ev.some((x) => new RegExp(`(?<![\\p{L}\\p{N}])${l}(?![\\p{Script=Latin}\\p{N}])`, 'u').test(x.text));
  const isLabel = (l: string) => !!ev[Number(l.slice(1)) - 1] && !inPassages(l);
  const own = dropProcessTalk(written);
  const named = own.text
    .replace(LINE_LABEL, (whole, before: string, label: string) => (inPassages(label) ? whole : before))
    .replace(LABEL_WITH_NAME, (whole, label: string, name: string, particle = '') => {
      if (!isLabel(label)) return whole;
      const pair = PAIRED.find((p) => p.some((x) => x === particle));
      return `${pair ? withParticle(name, pair[0], pair[1]) : `${name}${particle}`}[${label}]`;
    });
  const cited = named.replace(LABEL_AS_WORD, (whole, round: string | undefined, bare: string | undefined) => {
    const labels = (round ?? bare)!.match(/S\d+/g)!;
    return labels.every(isLabel) ? labels.map((l) => `[${l}]`).join('') : whole;
  });
  const out = resolveCitations(cited, (n) => ev[n - 1]?.id);
  return { ...out, dropped: out.dropped + own.dropped };
}

export function extractLinks(text: string): Array<{ target: string; display: string }> {
  const out: Array<{ target: string; display: string }> = [];
  for (const m of aside(text).text.matchAll(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g)) {
    const target = m[1]!.trim();
    if (target) out.push({ target, display: (m[2] ?? target).trim() });
  }
  return out;
}

export interface Section {
  heading: string;
  /** Markdown of the section, without its heading line. */
  text: string;
}

/** Split a body at level-2 headings. Text before the first heading has heading ''. */
export function sections(body: string): Section[] {
  const out: Section[] = [];
  const code = aside(body);
  let heading = '';
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text || heading) out.push({ heading: code.back(heading), text: code.back(text) });
    buf = [];
  };
  for (const line of code.text.split('\n')) {
    const m = /^##\s+(.*)$/.exec(line);
    if (m) {
      flush();
      heading = m[1]!.trim();
    } else buf.push(line);
  }
  flush();
  return out;
}

export const joinSections = (list: Section[]): string =>
  list
    .map((s) => (s.heading ? `## ${s.heading}\n\n${s.text}` : s.text))
    .join('\n\n')
    .trim();

/** A statement shorter than this is a label ("해당 없음", "비고"); the same label twice is not a repeat. */
export const REPEAT_MIN_CHARS = 30;

export interface Unit {
  /** Index of the line in the body. */
  line: number;
  text: string;
  cites: string[];
}

/**
 * The checkable units of a body: every paragraph line, list item and table row
 * that states something. Headings, table rules, verbatim embeds and code are not units.
 */
export function units(body: string): Unit[] {
  const out: Unit[] = [];
  const all = body.split('\n');
  const isEmbed = (t: string | undefined) => !!t && /^(?:[-*+]\s+)?\{\{원문:[^}]+\}\}$/.test(t.trim());
  const code = fencesOf(all);
  all.forEach((raw, line) => {
    if (code[line] || isTombstone(raw)) return;
    const text = raw.replace(MARK, '').trim();
    if (!text || /^#{1,6}\s/.test(text) || /^\|?\s*:?-{2,}/.test(text) || isEmbed(text) || /^>/.test(text)) return;
    // The bold line above an embedded source or picture names it; it states nothing.
    if (/^\*\*[^*]+\*\*$/.test(text) && isEmbed(all.slice(line + 1).find((l) => l.trim()))) return;
    const plain = text
      .replace(/\[@[a-z0-9_]+\]/g, '')
      .replace(/[|*_`>#-]/g, '')
      .trim();
    if (plain.length < 6) return;
    out.push({ line, text, cites: [...text.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => m[1]!) });
  });
  return out;
}

/**
 * Numbers a reader would rely on: amounts, counts, dates, article numbers.
 * List markers and citation numbers are not included.
 */
export function factualNumbers(text: string): string[] {
  // A picture's token names it by hex digits, which are no figure of anything (parse/cell-pictures.ts).
  const cleaned = spreadDates(text.replace(PICTURE, ' ').replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/, ' '))
    .replace(/\[@[a-z0-9_]+\]/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, (m) => m.replace(/[[\]|]/g, ' '))
    .replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/, ' ');
  const out = new Set<string>();
  for (const m of cleaned.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = m[0].replace(/,/g, '');
    if (n.length === 1 && Number(n) <= 1) continue; // "1개", "하나" style counts carry little risk
    out.add(n);
  }
  return [...out];
}

/**
 * Source text prepared for looking numbers up: thousands separators removed and
 * dotted dates ("2021.3.4.") spread out, so that 3 and 4 are found as numbers and
 * are not mistaken for the fraction of a decimal. A source that writes its numbers another way ("1.234,50 €",
 * "12 345") is looked through in the notation of the page too (util/notation.ts). `comma`: whether it writes decimals
 * with a comma, where the sources are too short to tell.
 */
export function numberHaystack(sources: string[], comma?: boolean): string {
  const told = sources.flatMap((s) => {
    const own = withPoints(s, comma);
    return own === s ? [s] : [s, own];
  });
  return spreadDates(told.join('\n').replace(/(\d),(?=\d{3})/g, '$1'));
}

/**
 * Dates spread into their parts ("2009.12.7." and "2009-12-07" → "2009 12 7"). Done to the text that is
 * checked as well as to the sources, or "2009.12.7." in a line would be read as the decimal
 * 2009.12 and found nowhere.
 */
export const spreadDates = (text: string): string =>
  text
    // "05.03.2025": the day first, as most of Europe writes it.
    .replace(/(?<![\d.])(0?[1-9]|[12]\d|3[01])\.\s?(0?[1-9]|1[0-2])\.\s?((?:19|20)\d{2})(?!\d)/g, (_, d, m, y) =>
      [+d, +m, y, ''].join(' '),
    )
    .replace(/(\d{2,4})\.\s?(\d{1,2})\.\s?(\d{1,2})\.?/g, '$1 $2 $3 ')
    // "2025-03-05" in a sheet is "2025년 3월 5일" in a sentence: the 3 is no other number than the 03.
    .replace(/(?<![\d-])((?:19|20)\d{2})-(0?[1-9]|1[0-2])(?:-(0?[1-9]|[12]\d|3[01]))?(?![\d-])/g, (_, y, m, d) =>
      [y, +m, ...(d ? [+d] : []), ''].join(' '),
    );

/** Numbers in `text` that do not occur in any of the cited source texts. */
export function ungroundedNumbers(text: string, sources: string[]): string[] {
  const haystack = numberHaystack(sources);
  return factualNumbers(text).filter((n) => !new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(haystack));
}

// ───────────────────────── amendment marks ─────────────────────────

export const MARK = /\{\{(개정|신설|삭제):([a-z0-9_]+)\}\}/g;

/** A line that only records that something was removed (a list marker may precede the mark). */
export const isTombstone = (line: string) => /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?\{\{삭제:[a-z0-9_]+\}\}\s*$/.test(line);

export const marksOf = (line: string): string[] => [...line.matchAll(MARK)].map((m) => m[0]);

export const markIds = (text: string): string[] => [...new Set([...text.matchAll(MARK)].map((m) => m[2]!))];

/** The text without amendment marks; lines that were only a mark disappear. */
export function stripMarks(text: string): string {
  return text
    .split('\n')
    .filter((l) => !isTombstone(l))
    .map((l) => l.replace(MARK, '').replace(COMPUTED_MARK, ''))
    .join('\n');
}

/** A computed value's formula, after the number it explains (compile/numbers.ts): `185억 원{{계산:1,824-1,639}}`. */
export const COMPUTED_MARK = /\{\{계산:([^{}]*)\}\}/g;
/** The formula said in words, for text that is read without the reader's markup (Markdown export, the page record). */
export const showComputed = (line: string): string =>
  line.replace(COMPUTED_MARK, (_, formula: string) => ` (${words.calc}: ${formula.trim()})`);

/** Put one mark on a line, in place of any it had: after the words, before the citations, inside the last cell of a table row. */
export function setMark(line: string, mark: string): string {
  const bare = line.replace(MARK, '');
  const cites = '((?:\\s*\\[@[a-z0-9_]+\\])*)';
  if (/^\s*\|.*\|\s*$/.test(bare))
    return bare.replace(new RegExp(`\\s*${cites}\\s*\\|\\s*$`), (_, c: string) => ` ${mark}${c.trim()} |`);
  return bare.replace(new RegExp(`\\s*${cites}\\s*$`), (_, c: string) => `${mark}${c.trim()}`);
}

const MARKS_AFTER = String.raw`(?:\s*(?:\[@[a-z0-9_]+\]|\{\{[^{}]*\}\}))*`;
const SENTENCE_END = `(?<=(?<![0-9])[.!?。？！]${MARKS_AFTER})`;
/** A stop after a number that does end a sentence: three words run up to it, none with a stop of its own, and a capital opens what follows. */
const ENDS_IN_NUMBER = String.raw`(?<=(?:\S*[^\s.!?]\s+){3}\S*[0-9][.!?]${MARKS_AFTER})\s+(?=["'“‘(]?[A-Z])`;
const SENTENCE_BREAK = new RegExp(`${SENTENCE_END}\\s+(?!\\[@)|${ENDS_IN_NUMBER}`);
/** Also before an amendment mark written straight after a sentence ("…한다.{{개정:a}}[@s]"): the mark and the citations after it are the line's, not the sentence's. */
const SENTENCE_BREAK_AT_MARKS = new RegExp(`${SENTENCE_END}(?:\\s+(?!\\[@)|(?=\\{\\{))|${ENDS_IN_NUMBER}`);

/**
 * The sentences of a text, each with the citations that follow it. A citation stands before
 * the full stop or after it ("…한다[@a]." and "…한다.[@a]", or "…한다. [@a]"); either way it stays
 * with its sentence. A full stop after a digit ends no sentence: "2021. 12. 7." is a date and "3.5%"
 * a number, and a sentence cut there leaves "12. 7." standing alone when its other half is taken out. English
 * sentences do end so ("It is correct as of 1 December 2026. The switchboard …"): there, by what stands around it.
 * Nor does the stop of an abbreviation ("Chevron U.S.A. Inc. v. …", util/stops.ts).
 * Every place that takes a line apart into sentences (claims, changes, a reviewer's fix, a lead kept
 * through an amendment, the shape of a page) cuts it here, so that they all mean the same sentence.
 */
export function sentencesOf(text: string, opts: { marksApart?: boolean } = {}): string[] {
  return rejoined(
    text
      .split(opts.marksApart ? SENTENCE_BREAK_AT_MARKS : SENTENCE_BREAK)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
