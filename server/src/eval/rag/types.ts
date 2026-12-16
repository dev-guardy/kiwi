/**
 * The comparison with plain retrieval-augmented generation (`cli eval rag`): what its pieces hand to
 * each other. docs/COMPARISON.md says what is measured and why it is set up this way.
 */

/**
 * The ways a model is given context for a question. All read the same files, extracted by the same
 * parser, embedded and reranked by the same models, and fill the same token budget.
 *
 *   rag-dense       the text cut into chunks of a fixed size; nearest chunks by embedding (naive RAG)
 *   rag-hybrid      the same chunks; BM25 and embeddings fused, then a cross-encoder (plain RAG done well)
 *   rag-planned     rag-hybrid, with a question that asks several things searched once per thing, as KiWi's
 *                   search for assistants does (search/plan.ts): query decomposition
 *   rag-selfquery   rag-planned, searching as well within the documents each thing asked names (their issuer, date,
 *                   title), by the same reading of the question: a self-querying retriever over the chunks' metadata
 *
 * and, each as rag-hybrid with one thing done differently (baseline.ts, techniques.ts):
 *
 *   rag-semantic    semantic chunking: the text cut where its meaning turns
 *   rag-parent      parent-document retrieval (small-to-big): small chunks searched, the larger chunk read
 *   rag-window      sentence-window retrieval: sentences searched, each read with those around it
 *   rag-contextual  contextual retrieval: each chunk indexed under a line a model wrote to situate it
 *   rag-hyde        HyDE: searched by a passage a model imagined as the answer
 *   rag-fusion      multi-query retrieval (RAG-Fusion): searched in several wordings, the lists fused
 *   rag-raptor      RAPTOR: summaries of clusters of chunks searched beside the chunks
 *
 *   wiki-sources    KiWi's search over the source passages only, without the pages written from them
 *   wiki            KiWi as an assistant gets it over MCP: pages and source passages together
 *   gold            no search at all: the places the reference answer was written from, handed over as they
 *                   are. What the answering model makes of exactly the right context, and so the most any
 *                   search could reach with this model, this judge and these questions
 *
 * `ext:<name>` is any other system: the context it found for each question, read from a file (external.ts),
 * cut to the same budget, answered from and graded like the rest.
 */
export const ARMS = [
  'rag-dense',
  'rag-hybrid',
  'rag-planned',
  'rag-selfquery',
  'rag-semantic',
  'rag-parent',
  'rag-window',
  'rag-contextual',
  'rag-hyde',
  'rag-fusion',
  'rag-raptor',
  'wiki-sources',
  'wiki',
  'gold',
] as const;
/**
 * The ways a model searches for itself (agentic.ts): the question and two tools, search and open, KiWi's or plain
 * RAG's, called as the model sees fit up to a few times. Asked for by name: each question then takes a model call
 * for every search, and `--arms all` does not include them.
 *
 *   wiki-agent      the model with KiWi's tools, as an assistant has them over MCP
 *   rag-agent       the same model with plain RAG done well (rag-planned) as its search, and the text around a chunk
 */
export const AGENT_ARMS = ['wiki-agent', 'rag-agent'] as const;
export type AgentArm = (typeof AGENT_ARMS)[number];
export const isAgentArm = (arm: string): arm is AgentArm => (AGENT_ARMS as readonly string[]).includes(arm);
export type External = `ext:${string}`;
export type Arm = (typeof ARMS)[number] | AgentArm | External;
export const isExternal = (arm: string): arm is External => arm.startsWith('ext:') && arm.length > 4;
/** The arms that search once and hand over what they found. */
export type SearchArm = Exclude<Arm, 'gold' | AgentArm>;
export const SEARCH_ARMS = ARMS.filter((a): a is Exclude<(typeof ARMS)[number], 'gold'> => a !== 'gold');
/** The arms a run has when none is named: plain RAG three ways, KiWi two ways, and the right context. The techniques are asked for by name, or all at once (`--arms all`): they have a model write for every chunk, which costs. */
export const USUAL_ARMS: Arm[] = ['rag-dense', 'rag-hybrid', 'rag-planned', 'wiki-sources', 'wiki', 'gold'];
/** Every other way of retrieving than KiWi's own that searches once: what `wiki` is set against. A model searching for itself is set against its like (`rag-agent` against `wiki-agent`). */
export const isOther = (arm: Arm): boolean => (arm.startsWith('rag-') && !isAgentArm(arm)) || isExternal(arm);
/** What a question asks for, which decides what answering it takes. */
export const KINDS = [
  'fact',
  'plain',
  'table',
  'multi',
  'cross',
  'summary',
  'survey',
  'change',
  'current',
  'none',
] as const;
/**
 *   fact     one statement in one place
 *   plain    the same, asked in everyday words instead of the document's own terms
 *   table    a value in a table, or in what was read from a chart or picture
 *   multi    two places of one document, far apart
 *   cross    two documents
 *   summary  what a whole document says: its reference is a point from each part of the document, and an
 *            answer is right when it states at least half of them
 *   survey   what several documents say about one subject: its reference is what each of three or more
 *            documents says of it, and an answer is right when it states at least half of those
 *   change   what an amendment changed: the reference gives what stood before and what stands now
 *   current  what stands now, where an earlier edition said otherwise: an answer from the old edition is wrong
 *   none     nothing in the documents answers it: the right answer is to say so
 */
export type Kind = (typeof KINDS)[number];
/** The kinds whose reference is a list of points, graded by how many of them an answer states. */
export const byPoints = (kind: Kind): kind is 'summary' | 'survey' => kind === 'summary' || kind === 'survey';
/** Readings the judge takes of an answer graded by points: a point counts when most of them say it is stated (answer.ts). */
export const READINGS = 3;

/** Where in the documents an answer stands: a stretch of one document's extracted text, independent of how anything cuts it. */
export interface Gold {
  document_id: string;
  /** The edition the words stand in. */
  version_id: string;
  /** Offsets of the quoted words in that edition's text as corpus.ts lays it out. */
  start: number;
  end: number;
  /** The quoted words. Empty where the place is known only as a page (questions brought in from outside): the stretch itself is the place. */
  quote: string;
  /** The passages of KiWi that hold those words. */
  segment_ids: string[];
  /**
   * The place is the whole document: all that is known is which document answers (a benchmark made for reading
   * one long text). Any piece of the document holds such a place; but a whole document is no "right context" to
   * hand over, and the `gold` arm leaves such a question out.
   */
  whole?: true;
}

/** Whether the right context of a question can be handed over: it has a place narrower than a whole document. */
export const rightContextKnown = (q: Question): boolean => q.gold.some((g) => !g.whole);

export interface Question {
  id: string;
  kind: Kind;
  question: string;
  /** The reference answer, written from the documents. Empty for `none`. */
  answer: string;
  /** For `summary` and `survey`: the points of the reference, one from each part of the document or from each document. */
  points?: string[];
  /**
   * For a question with set answers to choose among (a multiple-choice benchmark): the choices, of which `answer` is
   * the right one. The answering model is shown them and must choose; which it chose needs no judge.
   */
  options?: string[];
  /** Where the answer stands. Empty for `none`, and for a question brought in without a place. */
  gold: Gold[];
  /** Groups of the question's own (a domain, a kind of content): the report counts right answers under each. */
  tags?: string[];
}

export interface QuestionFile {
  made_at: string;
  seed: string;
  viewer: string;
  model: string;
  /** What the questions were written from: changes when a document is added, removed or read differently. */
  corpus: { documents: number; editions: number; characters: number; hash: string };
  /** Candidates written, and why the others were not kept. */
  candidates: { written: number; kept: number; dropped: Record<string, number> };
  questions: Question[];
}

/** One piece of context: a chunk, a source passage, or a section of a page. */
export interface Item {
  ref: string;
  /** The document or page it is from, and where in it: shown to the model above the text. */
  title: string;
  where: string;
  text: string;
  /** For a chunk: the stretch of its edition's text it covers. */
  range?: { version_id: string; start: number; end: number };
  /** For a source passage: itself. For a section of a page: the passages it cites. */
  segment_ids: string[];
  /** What the cross-encoder made of it, 0 to 1, where it was asked: by which the lists of several searches take turns (search/turns.ts). */
  relevance?: number;
}

export type Grade = 'correct' | 'partial' | 'wrong' | 'abstained';
export type Holds = 'yes' | 'partly' | 'no';

export interface Outcome {
  question_id: string;
  arm: Arm;
  grade: Grade;
  /** What the judge said of the answer, or of nothing when the model abstained. */
  why: string;
  answer: string;
  /** Whether the context held the reference answer (a model's judgment). Absent for `none`. */
  holds?: Holds;
  /** Whether every place the answer stands in was in the context: as text, or cited by a section in it. Absent for `none`. */
  evidence?: boolean;
  /** Of the items the answer cited, how many hold a place the answer stands in. Absent when it cited none, and for `none`. */
  cited_right?: number;
  cited?: number;
  /** For `summary` and `survey`: the share of the reference's points the answer states. */
  coverage?: number;
  /** For those: the points the judge read, and those all its readings agreed on (answer.ts, gradePoints). */
  judged_points?: number;
  judged_alike?: number;
  context_tokens: number;
  items: number;
  /** What the context was made of, in order, and which of it the answer cited: refs only, never text. */
  refs: string[];
  cited_refs: string[];
  retrieve_ms: number;
}
