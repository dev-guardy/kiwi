/**
 * The community's boards. The first are made when a member comes to ask, from what everyone may read: a model reads the
 * titles of the wiki's pages and files open to the widest class of reader and names the subjects people will talk about.
 * A board's name is shown to every reader, which is why it is drawn only from what every reader may read. A question goes
 * to the board its member names; one that names none known goes to the nearest. A wiki grows past its first files, and
 * where none of the boards is one a reader would look on, the member opens another (openBoard).
 */
import { z } from 'zod';
import { SHOWN } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { titleOverlap } from './blog.ts';
import { lensForTurn } from './lens.ts';
import { pagesFor } from './material.ts';

export interface Board {
  id: string;
  slug: string;
  name: string;
  description: string;
}

/** A board's address: its name, spaces as hyphens, nothing an address would read otherwise. Pure. */
export const boardSlug = (name: string): string =>
  name
    .trim()
    .replace(/[\s/\\?#%&+]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'board';

export async function allBoards(): Promise<Board[]> {
  return sql<Board[]>`select id, slug, name, description from community_boards order by created_at, name`;
}

const BoardsReply = z.object({
  boards: z.array(z.object({ name: z.string(), description: z.string().default('') })).default([]),
});

/** The longest a board's name is kept: a name of three English words ("Supply Chain Security") whole. */
const BOARD_NAME_MAX = 28;

/** A board's name on one line and within its length, cut where a word ends, never inside one. Pure. */
function boardName(name: string): string {
  const line = name.replace(/\s+/g, ' ').trim();
  if (line.length <= BOARD_NAME_MAX) return line;
  const cut = line.lastIndexOf(' ', BOARD_NAME_MAX);
  // Nor on a word that only joins it to what was cut ("Identity, Credentials and").
  return (cut > 0 ? line.slice(0, cut) : line.slice(0, BOARD_NAME_MAX))
    .replace(/(?:\s+(?:and|or|of|the|for|to|in|with|&))+$/i, '')
    .replace(/[\s,;:&/-]+$/, '');
}

/** The boards a reply names, cleaned: one line each, unlike each other, four to seven. Pure. */
export function cleanBoards(reply: z.infer<typeof BoardsReply>): Array<{ name: string; description: string }> {
  const out: Array<{ name: string; description: string }> = [];
  for (const b of reply.boards) {
    const name = boardName(b.name);
    if (name.length < 2 || /^(?:자유|기타|일반|general|other|misc)/i.test(name)) continue;
    if (out.some((x) => normName(x.name) === normName(name))) continue;
    out.push({ name, description: b.description.replace(/\s+/g, ' ').trim().slice(0, 80) });
  }
  // A name that is only the start of another's ("가람" beside "가람시", "퀼론" beside "퀼론모빌리티") is the same
  // board said shorter: the whole name stays.
  const whole = out.filter((b) => !out.some((o) => o !== b && normName(o.name).startsWith(normName(b.name))));
  return whole.slice(0, 8);
}

/** The boards, made from what everyone may read if there are none yet. */
export async function ensureBoards(taskId: string): Promise<Board[]> {
  const have = await allBoards();
  if (have.length) return have;
  const lens = await lensForTurn(0);
  const lines: string[] = [];
  if (lens) {
    const pages = await pagesFor(lens, { kinds: ['doc', 'concept', 'synthesis'], limit: 120 });
    lines.push(...pages.map((p) => `- ${p.title}`));
    const docs = await sql<{ title: string }[]>`
      select d.title from documents d
      where d.current_version_id is not null and ${SHOWN} and d.audience_id = any(${lens.audiences}) and d.level <= ${lens.clearance}
      order by d.updated_at desc limit 80`;
    lines.push(...docs.map((d) => `- ${d.title}`));
  }
  let made = lines.length
    ? await chatJson(
        {
          purpose: 'community.boards',
          taskId,
          maxTokens: 700,
          temperature: 0.4,
          system: prompts.social.community.boards.system,
          user: prompts.social.community.boards.user([...new Set(lines)].slice(0, 160)),
        },
        BoardsReply,
      )
        .then(cleanBoards)
        .catch((e) => {
          log.warn('community: boards not named', { error: errorMessage(e) });
          return [];
        })
    : [];
  if (made.length === 0) made = [prompts.social.community.fallbackBoard];
  // Two members may come to ask at once, and both have boards named: those of the first stand.
  await withLock(MADE, async (tx) => {
    const [had] = await tx`select 1 from community_boards limit 1`;
    if (!had) for (const b of made) await insertBoard(tx, b);
  });
  return allBoards();
}

const MADE = 'community.boards';
const insertBoard = (tx: Tx, b: { name: string; description: string }) => tx`
  insert into community_boards (id, slug, name, description) values (${randomId('brd')}, ${boardSlug(b.name)}, ${b.name}, ${b.description})
  on conflict (slug) do nothing`;

/** The most boards there are: more than a reader looks through is no order. */
export const BOARDS_MOST = 12;

/** The board there is that a name is of, or is as good as ("Licenses" beside "Software Licenses"). Pure. */
export function likeBoard<B extends Pick<Board, 'name'>>(name: string, boards: readonly B[]): B | undefined {
  const words = (x: string) =>
    new Set(
      x
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    );
  const within = (x: Set<string>, y: Set<string>) => x.size > 0 && [...x].every((w) => y.has(w));
  const [n, own] = [normName(name), words(name)];
  return boards.find((b) => {
    const [m, theirs] = [normName(b.name), words(b.name)];
    return m.startsWith(n) || n.startsWith(m) || within(own, theirs) || within(theirs, own);
  });
}

/**
 * A board for a question that none of them fits, named by the member who asks it: one there is where the name is as good
 * as its own, and nothing where it is no name. With as many as there may be, it takes the place of the oldest that nobody
 * has written on.
 */
export async function openBoard(asked: { name: string; description: string }): Promise<Board | undefined> {
  const [named] = cleanBoards({ boards: [asked] });
  if (!named) return undefined;
  return withLock(MADE, async (tx) => {
    const boards = await tx<
      Board[]
    >`select id, slug, name, description from community_boards order by created_at, name`;
    const had = likeBoard(named.name, boards);
    if (had) return had;
    if (boards.length >= BOARDS_MOST) {
      const [gone] = await tx`
        delete from community_boards where id = (
          select b.id from community_boards b
          where b.made_by is null and not exists (select 1 from community_threads t where t.board_id = b.id)
          order by b.created_at, b.name limit 1) returning id`;
      if (!gone) return undefined;
    }
    await insertBoard(tx, named);
    const [made] = await tx<Board[]>`
      select id, slug, name, description from community_boards where slug = ${boardSlug(named.name)}`;
    return made;
  });
}

/** The board a member named, or the nearest by name, or the first. Pure. */
export function boardNamed(name: string, boards: readonly Board[]): Board {
  const n = normName(name);
  return (
    boards.find((b) => normName(b.name) === n) ??
    [...boards].sort((a, b) => titleOverlap(b.name, name) - titleOverlap(a.name, name))[0]!
  );
}
