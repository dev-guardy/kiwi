/**
 * What a concept is called in the language of the wiki. A concept taken from an English paper comes with its English name,
 * and a Korean wiki had a page titled "Garam City" beside papers that all say 가람시. Before such a page is written the
 * name is looked for in the passages of the wiki's own language that are nearest to it, and taken only as one of them
 * prints it: nothing is translated or spelled out here, so a thing the wiki's own sources never name keeps the name it has.
 *
 * The name is kept with the sources that print it (topic_names). A page is titled with it only where it rests on one of
 * them (write/linkables.ts, conceptNames), and goes on answering to the first.
 */
import { z } from 'zod';
import { SHOWN } from '../auth/acl.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { OF_ANY_SPACE, ofSpace } from '../search/acl-filter.ts';
import { os } from '../search/os.ts';
import { INDEX } from '../search/schema.ts';
import { vectorsFor } from '../search/vectors.ts';
import { isFigureText } from '../segment/segmenter.ts';
import { errorMessage, log } from '../util/log.ts';
import { HANGUL, LATIN, normName } from '../util/text.ts';
import { countMentions, needle } from './mentions.ts';

/** Passages looked at, nearest first, for the few of them that are in the wiki's language: an English name is nearest to English ones. */
const LOOKED_THROUGH = 200;
const SHOWN_MOST = 8;
const PASSAGE_CHARS = 300;
/** A name longer than this is a sentence. */
const NAME_MOST = 40;
/** Asked more than once, since a slip is seldom made twice: a name all the answers give is taken. */
const ASKED = 3;

/** Whether a name or a text is in the script the wiki is written in. A Korean one may have foreign words in it, not the other way round. */
export const inOwnScript = (text: string): boolean =>
  config.contentLang === 'ko' ? HANGUL.test(text) : LATIN.test(text) && !HANGUL.test(text);

/** A passage a source has in the wiki's language. What a picture was read as is in that language whatever its source is in. */
const writtenHere = (text: string): boolean => inOwnScript(text) && !isFigureText(text);

/**
 * What the thing is and what the name found stands for are each written out before the two are held together, which is
 * what tells the bay of a dock from the dock.
 */
const Reply = z.object({
  what: z.string().nullish(),
  kind: z.string().nullish(),
  to: z.string().nullish(),
  to_is: z.string().nullish(),
  to_kind: z.string().nullish(),
  relation: z.string().nullish(),
});
export type Said = z.infer<typeof Reply>;
interface Passage {
  document_id: string;
  text: string;
}

/**
 * The name all the answers give, with the sources among `passages` that print it; nothing where they differ or none
 * prints it. Pure.
 */
export function agreedName(said: readonly Said[], passages: readonly Passage[]): { name: string; in: string[] } | null {
  const names = said.map((s) => {
    // A word for things of its kind is no name of one of them ("docking station" for a make of it), nor the other way round.
    const name = s.relation === 'same' && s.kind === s.to_kind ? (s.to?.trim() ?? '') : '';
    return name.length <= NAME_MOST && inOwnScript(name) ? name : '';
  });
  const [name = ''] = names;
  const norm = normName(name);
  if (norm.length < 2 || names.some((n) => normName(n) !== norm)) return null;
  const printed = passages.filter((p) => normName(p.text).includes(norm)).map((p) => p.document_id);
  return printed.length ? { name, in: [...new Set(printed)] } : null;
}

/** Give a concept the name it has in the wiki's language, where it goes by another. Returns the name it took. */
export async function nameInOwnLanguage(topicId: string, taskId?: string): Promise<string | null> {
  const [topic] = await sql<
    { name: string; name_norm: string; descriptor: string; space_id: string | null }[]
  >`select name, name_norm, descriptor, space_id from topics where id = ${topicId} and kind = 'concept' and status = 'active'`;
  if (!topic || inOwnScript(topic.name) || !config.llm.baseUrl) return null;
  try {
    const evidence = await sql<{ text: string }[]>`
      select s.text from topic_evidence e join segments s on s.id = e.segment_id
      where e.topic_id = ${topicId} order by e.origin = 'retrieval', strpos(s.text, ${topic.name}) = 0, s.id`;
    // Sources of the wiki's language that call it by this very name: that is its name in this language.
    if (evidence.some((e) => writtenHere(e.text) && countMentions(e.text, needle(topic.name)) > 0)) return null;
    const passages = await inOwnLanguage(`${topic.name}. ${topic.descriptor}`, topic.space_id);
    const said = await Promise.all(
      Array.from({ length: ASKED }, () =>
        chatJson(
          {
            purpose: 'compile.own_name',
            taskId,
            maxTokens: 500,
            system: prompts.ownName.system,
            user: prompts.ownName.user(
              topic.name,
              topic.descriptor,
              (evidence[0]?.text ?? '').slice(0, PASSAGE_CHARS),
              passages.map((p) => p.text),
            ),
          },
          Reply,
        ),
      ),
    );
    const agreed = agreedName(said, passages);
    if (!agreed) return null;
    const norm = normName(agreed.name);
    return await sql.begin(async (tx) => {
      // A source of that title has its overview under the name, and another concept its page: whether that one is this one is asked elsewhere (resolve.ts).
      const [taken] = await tx`
        select 1 from topics where kind = 'concept' and status = 'active' and name_norm = ${norm} and space_id is not distinct from ${topic.space_id} and id <> ${topicId}
        union all select 1 from documents where title_norm = ${norm} and space_id is not distinct from ${topic.space_id}`;
      if (taken) return null;
      for (const documentId of agreed.in)
        await tx`insert into topic_names (topic_id, name, norm, document_id) values (${topicId}, ${agreed.name}, ${norm}, ${documentId}) on conflict do nothing`;
      await tx`update topics set name = ${agreed.name}, name_norm = ${norm}, updated_at = now() where id = ${topicId}`;
      log.info('concept named in the language of the wiki', { topic: topicId, from: topic.name, to: agreed.name });
      return agreed.name;
    });
  } catch (e) {
    // It keeps the name it came with, and is asked about again when it is next written.
    log.warn('concept not named in the language of the wiki', { topic: topicId, error: errorMessage(e) });
    return null;
  }
}

/** The passages of the wiki's own language nearest to a text, of sources that are shown. */
async function inOwnLanguage(text: string, spaceId: string | null): Promise<Passage[]> {
  const [vector] = await vectorsFor([text]);
  if (!vector) return [];
  const res = await os<{ hits: { hits: Array<{ _source: { document_id: string; text: string } }> } }>(
    'POST',
    `/${INDEX.passages}/_search`,
    {
      size: LOOKED_THROUGH,
      _source: ['document_id', 'text'],
      query: {
        knn: {
          embedding: {
            vector,
            k: LOOKED_THROUGH,
            filter: {
              bool: {
                filter: [{ term: { type: 'segment' } }, ...(spaceId ? [ofSpace(spaceId)] : [])],
                must_not: spaceId ? [] : [OF_ANY_SPACE],
              },
            },
          },
        },
      },
    },
  );
  const own = res.hits.hits.map((h) => h._source).filter((p) => writtenHere(p.text));
  if (!own.length) return [];
  const shown = new Set(
    (
      await sql<
        { id: string }[]
      >`select d.id from documents d where d.id = any(${[...new Set(own.map((p) => p.document_id))]}) and ${SHOWN}`
    ).map((r) => r.id),
  );
  return own
    .filter((p) => shown.has(p.document_id))
    .slice(0, SHOWN_MOST)
    .map((p) => ({ document_id: p.document_id, text: p.text.slice(0, PASSAGE_CHARS).replace(/\s+/g, ' ').trim() }));
}
