/**
 * The community's boards. None is made beforehand: a question goes to the board of its field, and where there is none one
 * is opened for it. Made from a list of what the wiki held on its first day they were named for things and not for fields
 * ("Inventions", "Biographies"), and a member asked whether its question fitted one said yes: a lease stood under "City
 * Councils". So the question is weighed once it is chosen, by itself: what field is it of, what is the nearest board to
 * that field, and what would one for it be called, narrow, middle and wide. Code decides from the answers: the widest name
 * is opened, a board that has come to hold most of what is asked is parted, and there are never more than a reader looks
 * through. A board's name is shown to every reader, so only a question every reader may read opens one.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';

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

/** Boards to open, cleaned: one line each, unlike each other, none for whatever is left over. Pure. */
export function cleanBoards(reply: {
  boards: ReadonlyArray<{ name: string; description: string }>;
}): Array<{ name: string; description: string }> {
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

const MADE = 'community.boards';
const insertBoard = (tx: Tx, b: { name: string; description: string }) => tx`
  insert into community_boards (id, slug, name, description) values (${randomId('brd')}, ${boardSlug(b.name)}, ${b.name}, ${b.description})
  on conflict (slug) do nothing`;

/** The most boards there are: more than a reader looks through is no order. */
export const BOARDS_MOST = 16;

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
 * A board for a question that none of them fits: one there is where the name is as good as its
 * own, and nothing where it is no name. With as many as there may be, it takes the place of the
 * oldest that nobody has written on.
 */
export async function openBoard(asked: {
  name: string;
  description: string;
  /** Opened to part a crowded board: only a board of the very name stands for it. */
  apart?: true;
}): Promise<Board | undefined> {
  const [named] = cleanBoards({ boards: [asked] });
  if (!named) return undefined;
  return withLock(MADE, async (tx) => {
    const boards = await tx<
      Board[]
    >`select id, slug, name, description from community_boards order by created_at, name`;
    const had = asked.apart
      ? boards.find((b) => normName(b.name) === normName(named.name))
      : likeBoard(named.name, boards);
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

/** Questions a board holds before it can be too much for one, and how many there are in all by then. */
const CROWDED = { least: 12, among: 30, share: 1 / 3 };
/** The longest a name for a new board is: a field's, not a sentence's. Hangul says as much in half the letters. */
const newName = (name: string | undefined): string | undefined => {
  const line = (name ?? '').replace(/\s+/g, ' ').trim();
  const most = /[가-힣]/.test(line) ? 12 : BOARD_NAME_MAX;
  if (line.length < 2 || line.length > most || line.split(' ').length > 3) return undefined;
  return line.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
};

const Filed = z.object({
  nearest: z.coerce.number().int().catch(0),
  fits: z.string().default(''),
  open: z
    .object({
      middle: z.string().default(''),
      wide: z.string().default(''),
      description: z.string().default(''),
      of: z.string().default(''),
    })
    .partial()
    .nullish()
    .catch(undefined),
});
export type Filed = z.infer<typeof Filed>;

/**
 * Where a question goes by what was said of it: a board there is, or one to open. The nearest stands where it is of the
 * same field, or holds it as a part and is not crowded; else the board of the question's own field, under the widest name
 * that is one, or, to part a crowded board, under the middle one. Pure.
 */
export function whereTo<B extends Pick<Board, 'name'> & { threads: number }>(
  filed: Filed,
  boards: readonly B[],
): { board: B } | { open: { name: string; description: string; apart?: true }; else?: B } {
  const near = boards[filed.nearest - 1];
  const all = boards.reduce((n, b) => n + b.threads, 0);
  const crowded = !!near && all >= CROWDED.among && near.threads >= CROWDED.least && near.threads > all * CROWDED.share;
  const part = /part/i.test(filed.fits);
  if (near && !/another/i.test(filed.fits) && !(crowded && part)) return { board: near };
  const { middle, wide, description, of } = filed.open ?? {};
  const names = [{ name: newName(middle), description: description ?? '' }];
  if (!(crowded && part)) names.unshift({ name: newName(wide), description: of ?? '' });
  for (const { name, description } of names) {
    if (!name) continue;
    // Parted from a crowded board, a name may say that board's and more: "Contract law" beside "Law".
    const apart = crowded && part;
    const had = apart ? boards.find((b) => normName(b.name) === normName(name)) : likeBoard(name, boards);
    if (had && had !== near) return { board: had };
    if (!had && apart) return { open: { name, description, apart }, else: near };
    if (!had) return near ? { open: { name, description }, else: near } : { open: { name, description } };
  }
  return near ? { board: near } : { open: prompts.social.community.fallbackBoard };
}

/** The board for a question, opened where there is none of its field and `opens` allows it. */
export async function boardFor(
  question: { title: string; body: string; from: string },
  o: { opens: boolean; taskId: string },
): Promise<Board> {
  const boards = await sql<Array<Board & { threads: number }>>`
    select b.id, b.slug, b.name, b.description, (select count(*)::int from community_threads t where t.board_id = b.id) as threads
    from community_boards b order by b.created_at, b.name`;
  const f = prompts.social.community.file;
  const filed: Filed = await chatJson(
    {
      purpose: 'community.boards',
      taskId: o.taskId,
      maxTokens: 400,
      temperature: 0,
      system: f.system,
      user: f.user(boards, question),
    },
    Filed,
  ).catch((e) => {
    log.warn('community: a question not weighed for its board', { error: errorMessage(e) });
    return { nearest: 0, fits: '' };
  });
  const to = whereTo(filed, boards);
  if ('board' in to) return to.board;
  const opened = o.opens ? await openBoard(to.open) : undefined;
  if (opened ?? to.else) return (opened ?? to.else)!;
  // Nothing near it and nothing to open: the board for questions of any kind.
  const { fallbackBoard } = prompts.social.community;
  await withLock(MADE, (tx) => insertBoard(tx, fallbackBoard));
  return (await allBoards()).find((b) => b.slug === boardSlug(fallbackBoard.name)) ?? (await allBoards())[0]!;
}
