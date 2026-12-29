/**
 * The community's boards. They are made once, the first time a member comes to ask, from what everyone may read: a
 * model reads the titles of the wiki's pages and files open to the widest class of reader and names the subjects
 * people will talk about. A board's name is shown to every reader, which is why it is drawn only from what every
 * reader may read. A question goes to the board its member names; one that names none known goes to the nearest.
 */
import { z } from 'zod';
import { SHOWN } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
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
  for (const b of made)
    await sql`
      insert into community_boards (id, slug, name, description) values (${randomId('brd')}, ${boardSlug(b.name)}, ${b.name}, ${b.description})
      on conflict (slug) do nothing`;
  return allBoards();
}

/** The board a member named, or the nearest by name, or the first. Pure. */
export function boardNamed(name: string, boards: readonly Board[]): Board {
  const n = normName(name);
  return (
    boards.find((b) => normName(b.name) === n) ??
    [...boards].sort((a, b) => titleOverlap(b.name, name) - titleOverlap(a.name, name))[0]!
  );
}
