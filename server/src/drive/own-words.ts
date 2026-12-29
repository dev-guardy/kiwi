/**
 * The wiki's own writing, handed back to it as a source.
 *
 * Somebody saves a page as a picture, prints it to a PDF or pastes an answer into a memo and hands that in. Read as any
 * source is, what an agent once wrote becomes what the next page cites: on one wiki a picture of a thread, uploaded to
 * show a colleague, came to stand under nine pages as the source that bore them out. A wiki that cites itself is sure of
 * more and more on no more than it had.
 *
 * It is told by its words. Its letters are held against what the agents had written before it came, less what they had
 * quoted there: a rule is no writing of theirs because a page copies its articles out, and a new edition of that rule,
 * most of which the page has as well, is news. What is neither theirs nor quoted by them is what the source itself has
 * to tell, and with more than a little of that it is kept: a memo that quotes a page and goes on is a memo.
 */
import { sql } from '../db.ts';
import { plainText } from '../search/indexer.ts';
import { lettersOf, Said } from '../search/said.ts';

/** Longer than this is no page of a wiki. */
const PAGE_LETTERS = 40_000;
/** Phrases looked for, and how many of them a piece of writing has to hold to be looked at closely. */
const PHRASES = 16;
const HELD = 2;
const PHRASE_LETTERS = 14;
/** The pieces of writing that hold the most of them. */
const LOOKED_AT = 24;
/**
 * So much of a source is known here already, and so much of it in the agents' words, where it is theirs come back. A
 * picture of a screen has the menus beside the page, and the first lines of what is under it: two there were came to
 * 0.88 and 0.61. Of fifty other sources none came to 0.01 in the agents' words.
 */
const KNOWN = 0.75;
const KNOWN_OF_PICTURE = 0.55;
const THEIRS = 0.5;

export interface OwnWriting {
  title: string;
  body: string;
  required_audiences: string[];
  level: number;
  evidence_segment_ids: string[];
}

/** Marks of sources, as a page keeps them ("[@seg_…]") and as it shows them ("[1]", "[2,3]", "[4]~[6]"). */
const unmarked = (text: string): string => text.replace(/\[@[^\]]*\]|\[\d+(?:\s*[,~–-]\s*\d+)*\]/g, '');

/** Stretches of a text long enough to be nobody else's, from all along it. Pure. */
export function phrasesOf(text: string, most = PHRASES): string[] {
  const lines = unmarked(text)
    .split(/[\n.!?。"“”'‘’「」『』()[\]{}<>*_#|·:;,]+/u)
    .map((line) => line.trim())
    .filter((line) => lettersOf(line).length >= PHRASE_LETTERS);
  const step = Math.max(1, lines.length / most);
  return [
    ...new Set(
      Array.from({ length: Math.min(most, lines.length) }, (_, k) => {
        const words = lines[Math.floor(k * step)]!;
        // From inside it: the ends are where a line of a picture is cut.
        const from = Math.max(0, Math.floor((words.length - PHRASE_LETTERS * 1.5) / 2));
        return words.slice(from, from + Math.ceil(PHRASE_LETTERS * 1.5)).trim();
      }),
    ),
  ];
}

/** How much of a text is known from what was written here and what that quotes, and how much of it is their own words. Pure. */
export function sharesOf(
  text: string,
  written: readonly string[],
  quoted: readonly string[],
): { known: number; theirs: number } {
  const [all, sources] = [new Said(), new Said()];
  for (const q of quoted) for (const said of [all, sources]) said.add(q);
  for (const w of written) all.add(unmarked(w));
  const known = all.share(unmarked(text));
  return { known, theirs: known - sources.share(unmarked(text)) };
}

const escaped = (phrase: string) => `%${phrase.replace(/[\\%_]/g, '\\$&')}%`;

/** What the agents had written before `before` that holds some of these phrases, most of them first. */
async function writtenWith(phrases: string[], before: Date): Promise<OwnWriting[]> {
  const like = phrases.map(escaped);
  const rows = await sql<Array<OwnWriting & { of: string }>>`
    select r.article_id as of, r.title, concat_ws(E'\n', r.title, r.summary, r.body) as body,
           r.required_audiences, r.level, r.evidence_segment_ids
    from revisions r where r.author_type <> 'user' and r.created_at < ${before} and r.body like any(${like})
    union all
    select t.id, t.title, concat_ws(E'\n', t.title, t.body, t.origin->>'quote'), t.required_audiences, t.level, t.evidence_segment_ids
    from community_threads t where t.created_at < ${before} and (t.title like any(${like}) or t.body like any(${like}))
    union all
    select c.id, coalesce(t.title, a.title, ''), c.body, c.required_audiences, c.level, c.evidence_segment_ids
    from comments c left join community_threads t on c.target_type = 'thread' and t.id = c.target_id
    left join lateral (select title from articles where topic_id = c.target_id and c.target_type = 'page' limit 1) a on true
    where c.author_type = 'agent' and c.created_at < ${before} and c.body like any(${like})`;
  const best = new Map<string, { row: OwnWriting; held: number }>();
  for (const { of, ...row } of rows) {
    const held = phrases.filter((p) => row.body.includes(p)).length;
    if (held > (best.get(of)?.held ?? 0)) best.set(of, { row, held });
  }
  return [...best.values()]
    .sort((a, b) => b.held - a.held)
    .slice(0, LOOKED_AT)
    .map((x) => x.row);
}

/**
 * The agents' writing a source consists of, where it says little else, the most of it first; undefined where it is a
 * source like any other. `before`: when it was handed in. `open`: whether all its readers may read a piece of writing:
 * what they may not is news to them.
 */
export async function ownWriting(
  source: { text: string; picture: boolean; before: Date },
  open: (w: OwnWriting) => boolean,
): Promise<OwnWriting[] | undefined> {
  if (lettersOf(source.text).length > PAGE_LETTERS) return undefined;
  const phrases = phrasesOf(source.text);
  if (phrases.length < HELD) return undefined;
  const found = (await writtenWith(phrases, source.before)).filter(open);
  if (phrases.filter((p) => found.some((w) => w.body.includes(p))).length < HELD) return undefined;
  const ids = [...new Set(found.flatMap((w) => w.evidence_segment_ids))];
  const quoted = ids.length
    ? (await sql<{ text: string }[]>`select text from segments where id = any(${ids})`).map((s) => s.text)
    : [];
  const { known, theirs } = sharesOf(
    source.text,
    found.map((w) => plainText(unmarked(w.body))),
    quoted,
  );
  return known >= (source.picture ? KNOWN_OF_PICTURE : KNOWN) && theirs >= THEIRS ? found : undefined;
}
