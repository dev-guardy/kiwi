/**
 * The recipe of the knowledge compiler: which instructions a page was written with.
 *
 * The instructions themselves are in the content pack (content/ko.ts, content/en.ts), one
 * set per language pages can be written in. A prompt is advice; the rules that must hold
 * are enforced in code after the model replies (citations resolve, numbers appear in the
 * cited source, every segment is covered, schema validates). Change PROMPT_VERSION whenever
 * the wording changes in a way that should cause articles to be rebuilt.
 */
import { prompts } from '../content/index.ts';

// 2026-12-08.1: rules and roles for any kind of document, not regulations only; a memo of the
// whole document as background; passages from elsewhere in the document as sources; a warning on
// passages whose tables were read broken.
// 2026-12-08.2: claims told apart (fact, opinion, forecast, synthesis, unconfirmed), opinions and
// forecasts said with who and when, scope kept, computed values with their formula, no contact
// details; every source shown with what its document is; the verifier quotes what supports each
// line (compile/claims.ts).
// 2026-12-08.3: numbers from a source in another language keep their digits; a value its author
// changed later is stated with the later value; a correcting document read with the one it corrects.
// Since, without a new version: a passage that only identifies its document gets no line when a
// page's gaps are filled, and the verifier takes no title or heading as support for more than it
// says. Pages on older versions take this up as they are written again, those already on .3 at
// the next version; a line added to cover a passage whose only support is its source's title is
// taken out by code in any case (claims.ts, titleOnly). A table of three columns or more is carried
// over as a table, not as list items running each row's values together. Notices about a document
// itself (a disclaimer, a compliance notice, what an issuer's ratings mean) are not written up as
// facts about a page's subject: a page on a company carried eight lines of one broker's notice.
// 2026-12-12.1: a citation is a mark after what it supports, never a word of the sentence ("[S3] focuses on …"
// read, once the mark was shown as a note or taken out for a search, as a sentence with no subject: 22 of 559
// pages on concepts had one); a source is a document, so two passages of one document are not set against each
// other under "Differences between sources".
// 2026-12-12.2: showing a passage whole never stands in for writing it (editorial rule 4); a passage of prose the
// writer showed whole is taken out and owed like any passage left out (compile/write/evidence.ts, writtenOut).
// 2026-12-12.3: who made an opinion or a forecast, and when, is said in words in the sentence and once under a
// heading, not as a note after every line ("…상황이다[@a]. (협회, 2023.)" stood on 290 lines of a wiki of Korean
// reports); the note code adds where nobody said it goes inside the sentence (compile/claims.ts, beforeCites). A
// comparison of sources is said in words, never as a note of citations ("(Synthesis of [S3] and [S5])").
// 2026-12-12.4: every sentence names who or what it is about; a pronoun stands only for what its own sentence or the
// subject of the one before names. A line is read alone, in search results and by assistants: "She was first changed
// into a vapour", after a sentence about a witch, was the witch's mother in the poem and nobody in the answer, which
// said the documents did not hold it; with the mother named it was answered from the same context.
// 2026-12-13.1: a page on one subject across sources (a concept) owes each of its sources what that source says of the
// subject, not all it says: filling a concept page's gaps took in the rest of an article (a witness's story on the page
// of another man), and the page then answered for questions about the other. The gap filler is given the subject.
// The rule that a page is written in the wiki's language whatever its sources' (the content packs' articleFormat,
// 2026-12-17) came without a new version: a page written in a source's language before it is written again with
// the next change to it, or at once with `cli rewrite`. So did the rule that a concept page's body does not open
// with the lead's definition again under any heading ("Definition and Scope" restated the lead on most concept pages
// of a wiki of ten NIST and CISA publications, 2026-12-17). Nor did the rule that an overview says what a page's part
// lists where it is a list or a table, without writing out its items (a roster of thirty posts ran as one sentence
// under a section of a document's overview, 2026-12-17). Nor did the rule that a concept page's lead defines the
// concept itself, not by a sentence defining another term that lists it ("'heads of units' means …, the chairman"
// led a chairman's page and stood for it in search results and in its description to search engines, 2026-12-18).
export const PROMPT_VERSION = '2026-12-13.1';

/**
 * A change to the instructions of one kind of page should rebuild that kind only.
 * The recipe a page was written with is PROMPT_VERSION plus the entry of its kind.
 * doc 5: an overview is shown a passage of every page written from its document and owes each page a
 * line saying what it is about (compile/context.ts, pagePassage); before, it was shown the document's
 * parts with no word of which pages there were, and a long document's overview could name none of them.
 * doc 6: an overview carries over in full what it holds (the blocks with no page of their own), and owes every line
 * of it as a section owes its own (compile/write/carried.ts, findGaps); before, it gave each part "a sentence or two",
 * and a document that was its overview alone had a tenth to two fifths of what it says on a page (page-rule.ts).
 * changes 1: under each clause after an amendment stand the words the amendment took out and put in, compared
 * word for word (segment/reworded.ts), and the page says what changed from that list; before, a page read two long
 * clauses against each other and called added what had stood there all along.
 * synthesis 2: a cell no source fills is left as a dash (before, "not given" was written in it as a value, which no
 * passage supports), a row of several sources' values cites them all, and a comparison of authors' values for one
 * item has a layout of its own, a row to an author; the reading-matter kinds (briefing, explainer, roundup) came with it.
 * concept 1: a concept page is laid out in the order readers ask (who holds it or what state it is in now, how it comes
 * about, what it does, then each source's further rules), its lead says the incumbent or the present state where a
 * source does, and a source's incidental rules share one last section; before, it went source by source, and the page
 * on a post opened on its seal and its travel approvals and never said who held it, which its roster source did.
 * concept 2: a value that changes with time is given as the latest source has it, with its date; before, three
 * reports' share prices and holdings stood side by side ("53.0% or 53.47%"), none with its day (compile/write/dated.ts).
 */
export const KIND_VERSION: Record<string, string> = { doc: '6', synthesis: '2', changes: '1', concept: '2' };

export function promptVersion(kind: string): string {
  const own = KIND_VERSION[kind];
  return own ? `${PROMPT_VERSION}+${kind}${own}` : PROMPT_VERSION;
}

/** Bumped when the amending instructions change (they end with the editorial rules). Recorded with each amended revision. .4: a changed value is stated with the earlier one and its date, never struck through. .5: an amended source comes with what the amendment took out and put in, word for word. */
export const AMEND_VERSION = '2026-12-08.5';

/** What the writer of one kind of page is asked to do: its role, the editorial rules, the form of the reply. */
export const writerTask = (kind: keyof typeof prompts.writer.role): string =>
  `${prompts.writer.role[kind]}\n\n${prompts.editorialRules}\n\n${prompts.writer.format}`;

/**
 * The system prompt of every call that reads a page's sources, and the message that follows it.
 *
 * Writing a page and checking it read the same passages, and the passages are most of what
 * either call sends. A model server reads again only what differs from what it has just read,
 * from the first character that differs (a hosted model charges a fraction for the rest, a
 * server of our own skips the work). So both calls open alike, to the letter: this system
 * prompt, then the passages as `renderEvidence` writes them, and only then the task (what is
 * to be done, with what, answered how). Nothing that differs between the two calls, and
 * nothing about the one page, may stand before the passages. docs/SCALING.md has the figures.
 */
export const sharedSystem = (): string => prompts.shared.system;

export const sourcesFirst = (renderedSources: string, task: string, rest: string[] = []): string =>
  [sourcesOpening(renderedSources), prompts.shared.task(task), ...rest].join('\n\n');

/** What both messages begin with. Sent by itself ahead of them where the model server keeps what it has read (llm/ahead.ts). */
export const sourcesOpening = (renderedSources: string): string => prompts.shared.sources(renderedSources);

export const amendSystem = (): string => `${prompts.amend.system}\n\n${prompts.editorialRules}`;
