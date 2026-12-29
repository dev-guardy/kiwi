/**
 * How a question is to be searched: the searches it takes, and whether it asks about a source as a whole.
 *
 * "How many crates does the northern depot keep, and by when must the southern one report?" is two
 * questions in one sentence. Searched as it stands, it is judged as a whole: the passages about the
 * first thing fill the head of the list and the one passage about the second stands below them, out
 * of what an assistant has room to read. Measured (docs/COMPARISON.md), a question of two parts had
 * both its places in the context less than half as often as it had one. So the answering model is
 * asked, once and briefly, what the question asks for; each thing is then searched and judged on its
 * own, and the lists are taken in turn.
 *
 * "What does the leave instruction lay down?" asks for no passage at all but for the document, which
 * no three passages are. The same call says so (`whole`), and the search then gives the source part by
 * part (api/agent.ts). "How do the brokers see next year's profit?" asks for what each of several
 * sources says (`across`): the best five passages may all be one firm's, so the sources are taken in turn.
 *
 * "What does SK Securities' report of 28 January put next year's profit at?" says where its answer is to come
 * from. Ten firms report on one company in nearly the same words, and the passage of the one that was named
 * need not be among the sixty nearest. The same call says which source a search names (`named`), as far as the
 * question says: the search then looks within that source as well (search/queries.ts, namedFilters), and what
 * it finds there goes before what is as good from elsewhere (search/given.ts, namedFirst).
 *
 * "Which carmaker opened a plant in Ohio and recalled 40,000 vehicles in March?" is answered by a name, which one
 * sentence of each article states; "how is the pension paid by the years paid in, and what is planned to make up for
 * it?" is answered by an account that runs over a passage, its figures and conditions with it. The same call says
 * which (`brief`): a long passage of a question whose answer is short is given by the lines of it that answer, so
 * that the passages of every source it needs fit what an assistant reads; any other question has its passages whole
 * (api/agent.ts, byTheirLines).
 *
 * All of it is for the model to say: no wording decides any of it here. A name or a few words are one search
 * without asking (there is nothing to split, and a model call would only add its wait). When the model
 * does not answer in time, or planning is off, or no model is configured, the question is searched as
 * it stands.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { askOf, QUESTION_CHARS, sentencesIn } from './asked.ts';

/**
 * The most searches one question becomes. Four: a question that describes one thing by the facts several reports
 * give of it has had up to four such facts (the multi-hop benchmarks ask for two to four), and with three the
 * fourth fact's passage was never looked for.
 */
export const MAX_SEARCHES = 4;
/** Fewer words than this cannot ask two things. */
const LEAST_WORDS = 5;

/** The document a question says its answer is to come from, as far as the question says. */
export interface NamedSource {
  /** Who issued or wrote it, in the question's words. */
  issuer?: string;
  /** The date it bears: a day, a month or a year (YYYY-MM-DD, YYYY-MM, YYYY). */
  date?: string;
  /** Its title, or what the question calls it. */
  title?: string;
}

const Named = z
  .object({ issuer: z.string().nullish(), date: z.string().nullish(), title: z.string().nullish() })
  .nullish();
/**
 * The searches a reply may bring, at most. A reply with more (a question listing ten companies) is read for its first
 * ones, in the order given, as is the list of what each names, which stands beside the searches: refusing it whole left
 * the question unplanned (two questions of three hundred in a benchmark).
 */
const SEARCHES_MOST = 8;
const Reply = z.object({
  searches: z.array(z.string()).transform((l) => l.slice(0, SEARCHES_MOST)),
  named: z
    .array(Named)
    .nullish()
    .transform((l) => l?.slice(0, SEARCHES_MOST)),
  whole: z.boolean().optional(),
  across: z.boolean().optional(),
  brief: z.boolean().optional(),
});

/** What the model said of a source, kept where it says anything: trimmed, a date only in the form the search can use. */
function namedOf(raw: z.infer<typeof Named>): NamedSource | undefined {
  const words = (v: string | null | undefined) => v?.replace(/\s+/g, ' ').trim().slice(0, 160) || undefined;
  const [issuer, title, said] = [words(raw?.issuer), words(raw?.title), words(raw?.date)];
  const date = said && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(said) ? said : undefined;
  return issuer || title || date
    ? { ...(issuer ? { issuer } : {}), ...(date ? { date } : {}), ...(title ? { title } : {}) }
    : undefined;
}

const lettersOf = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/**
 * The one search a question told in several sentences was read as, with the names the question says its answer is to come
 * from. The model puts a name in `named` and leaves it out of the search, as it should with who reported one of several
 * facts; but "현대차의 내년 영업현금흐름은?" read as a search for next year's cash flow found every other firm's. Only names
 * the question says: the model also gives a source a name of its own ("a report of the company").
 */
function withItsNames(search: string, named: NamedSource | undefined, question: string): string {
  const [has, said] = [lettersOf(search), lettersOf(question)];
  const names = [named?.issuer, named?.title].filter((name) => name && said.includes(lettersOf(name)));
  const missing = names
    .join(' ')
    .split(' ')
    .filter((word) => !has.includes(lettersOf(word)));
  return askOf([...new Set(missing), search].join(' '));
}

export interface Plan {
  /** The question itself, or one search per thing it asks for (at most four). */
  searches: string[];
  /**
   * Whether the question asks what a source as a whole says or contains, and not for something in it, as the
   * model that read it said. Absent when nobody read it (a few words, no model, a late answer).
   */
  whole?: boolean;
  /**
   * Whether the question asks what several sources say about one subject (how the firms see it, what each
   * regulation lays down, where they differ), as the model that read it said. Absent when nobody read it.
   */
  across?: boolean;
  /**
   * Whether what the question asks for is short (a name, a figure, a date, yes or no), however many facts it gives to
   * say what it asks about, as the model that read it said: true only, and absent otherwise, and for a question about
   * a whole source. Absent when nobody read the question.
   */
  brief?: true;
  /**
   * For each search, in order, the source the question says its answer is to come from, as the model that read it
   * said; nothing for a search that names none. Absent when no search names one, and when nobody read the question.
   */
  named?: Array<NamedSource | undefined>;
  /** The model was asked and did not answer in time, or failed: the question is searched as it stands, and whoever depends on its reading may ask again. */
  late?: true;
}

const planned = new TtlCache<Plan>(600_000, 2000);

/**
 * How the questions put to the model fared, since the process started: asked, answered too late, failed.
 * A measurement reads this to say how many of its questions were searched as they stood for want of a reading.
 */
export const planning = { asked: 0, late: 0, failed: 0 };

/** Tests only. */
export function forgetPlans(): void {
  planned.clear();
}

/** How a question is to be searched. */
export async function planQuestion(q: string): Promise<Plan> {
  const question = askOf(q, QUESTION_CHARS);
  const asItStands: Plan = { searches: [askOf(question)] };
  if (!config.searchPlan.on || !config.llm.baseUrl || !config.llm.model || question.split(' ').length < LEAST_WORDS)
    return asItStands;
  const known = planned.get(question);
  if (known) return known;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>(
    (done) => (timer = setTimeout(() => done(undefined), config.searchPlan.timeoutMs)),
  );
  planning.asked++;
  try {
    const reply = await Promise.race([
      chatJson(
        { purpose: 'search.plan', system: prompts.plan.system, user: question, maxTokens: 300, temperature: 0 },
        Reply,
      ),
      late,
    ]);
    if (!reply) {
      planning.late++;
      return { ...asItStands, late: true };
    }
    // Each search with the source it names, the same search once.
    const said = new Map<string, NamedSource | undefined>();
    reply.searches.forEach((s, i) => {
      const search = askOf(s);
      if (search && !said.has(search)) said.set(search, namedOf(reply.named?.[i]));
    });
    const searches = [...said.keys()].slice(0, MAX_SEARCHES);
    // One search is the question itself, in the asker's own words, where it is one sentence. Where more is told, what
    // the model says to look for: the circumstances told before the question are searched too otherwise, and their
    // passages stand before the one that answers. A question about a whole source is one search.
    // A question across sources is about no one source as a whole. Searched as it stands it names no one source; split
    // into a search for what each source says ("does the Verge's article say this, while TechCrunch's says that?"),
    // each search keeps the source it names, and looks within it.
    const across = reply.across === true;
    const whole = reply.whole === true && !across;
    const several = searches.length > 1 && !whole;
    const named = several
      ? searches.map((x) => said.get(x))
      : across
        ? []
        : [searches.length ? said.get(searches[0]!) : undefined];
    const [one] = searches;
    const plan: Plan = {
      searches: several
        ? searches
        : searches.length === 1 && sentencesIn(q).length > 1
          ? [withItsNames(one!, said.get(one!), question)]
          : [question],
      whole,
      across,
      ...(reply.brief === true && !whole ? { brief: true as const } : {}),
      ...(named.some(Boolean) ? { named } : {}),
    };
    planned.set(question, plan);
    return plan;
  } catch (e) {
    planning.failed++;
    log.warn('planning a search failed', { error: errorMessage(e) });
    return { ...asItStands, late: true };
  } finally {
    clearTimeout(timer);
  }
}

/** The searches a question takes: itself, or one per thing it asks for (at most four). */
export const planSearches = async (q: string): Promise<string[]> => (await planQuestion(q)).searches;
