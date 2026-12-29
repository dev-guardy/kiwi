/**
 * What the writing step works with: the kinds of page, the topic being written, the documents and passages shown
 * to the writer (DocInfo, Ev), the page as it stood (Prior) and as one of its versions is built (Built).
 */

import type { Listing } from '../../people/listed.ts';
import type { SourcedName } from '../aliases.ts';
import type { Amendment } from '../amend.ts';
import type { LineSupport } from '../claims.ts';
import type { HumanMeta, HumanRecord, StaleLine } from '../human.ts';

export type Kind = 'doc' | 'section' | 'concept' | 'changes' | 'synthesis';

/** How long a page across documents stands aside while one of its documents is still being read or written up. */
export const CONCEPT_WAIT_MS = 20_000;
/** How long the overview of a source does, while the source is read for whom it lists: that takes some seconds. */
export const PEOPLE_WAIT_MS = 4_000;

export interface Topic {
  id: string;
  kind: Kind;
  document_id: string | null;
  version_id: string | null;
  name: string;
  name_norm: string;
  descriptor: string;
  status: string;
  dirty_reasons: Array<Record<string, unknown>>;
}

export interface DocInfo {
  id: string;
  /** Empty for a source that is not shown (`kept`), as its number and issuer are: nothing written from it may name it. */
  title: string;
  /** A source worked from and not shown (auth/acl.ts, keptAudience): its title, for the name of its own page and nothing else. */
  kept?: string;
  audience_id: string;
  level: number;
  rule_no: string | null;
  issuer: string | null;
  issued: string | null;
  revision_kind: string | null;
  format?: string | null;
  /** What the file's numbered places are (the version's extraction record): 'slide' for a deck, whatever its format. */
  unit?: string | null;
  /** What the document is, in one line (ingest/profile.ts): shown with its passages to whoever writes or checks from them. */
  profile?: string;
  /** It is in another language than the wiki's, by its profile: a table of few words does not say so itself. */
  foreign?: true;
  /** The year it spoke, of a source that says what was so at a time years ago (ingest/profile.ts, saidIn). */
  said_in?: string;
  /** It says what was held or found at the time and is not itself the rule: so do the cases it tells, each at its own time. */
  tells_its_time?: true;
}

/** One source segment as given to the models. */
export interface Ev {
  id: string;
  document_id: string;
  label: string;
  path: string[];
  /** Full text, used for grounding checks. */
  text: string;
  /** What the model reads; a diff excerpt for long amended clauses. */
  shown: string;
  tokens: number;
  role: 'current' | 'old' | 'new';
  /** Coverage group that must be cited at least once, if any. */
  group?: string;
  /** For 'changes': what happened to this clause. */
  change?: 'modified' | 'added' | 'removed';
  /** From elsewhere in the same document: a passage the page's own passages rely on (compile/context.ts). Owed no coverage. */
  context?: boolean;
  /** From another source: a passage the page's own passages name (`to`), or that names one of them (`from`), with the words that do (compile/write/linked.ts). Owed no coverage. */
  linked?: { way: 'to' | 'from'; said: string };
  /** From a document that corrects one of the page's sources, named here (compile/corrections.ts). Owed no coverage. */
  corrects?: string;
  /** It repeats what a clause of another document said before an amendment (compile/restated.ts): that clause as it now reads, by id, its name and the date of the amendment. */
  restates?: { clause: string; name: string; date: string | null; taken: string[]; brought: string[] };
  /** It stands in an earlier edition of its document and not in the one in force: that edition's number and date, as far as they are known. */
  former?: string;
  /** Its numbers or table structure were not read reliably (compile/trust.ts): the writer is told not to restate them. */
  untrusted?: boolean;
  /** Whether its source writes decimals with a comma ("65,986 km" is under a hundred), told from all of the source at hand (util/notation.ts). */
  comma?: boolean;
  /** The year of the case it tells, where its source tells several (records/around.ts); null for one of late. Before the source's own year. */
  said_in?: string | null;
  /** Written down by a machine from a recording (compile/trust.ts): the writer is told that it may be misheard. */
  heard?: boolean;
  /** Messages people wrote one another (compile/trust.ts): owed what they came to, and no line of theirs by itself. */
  talk?: boolean;
  /** For a clause an amendment reworded, on its passage after: the words that went and those that stand in their place, as the writer is told them (segment/reworded.ts). */
  differs?: string[];
  /** What its tables come to, counted by code (tables/facts.ts): shown under it, and no part of its text. */
  counted?: string;
  /** Whom it lists, where its source is a list of people (people/listed.ts): they are looked up, and no line of theirs is owed. */
  lists?: string[];
  /** And how many people are in each of its units, which its tables are checked against (unit-rows.ts). */
  units?: Listing['units'];
  /** The passage's kind as the segmenter gave it (a clause, a paragraph, a table, a picture …). */
  kind?: string;
}

export interface Variant {
  variant_key: string;
  document_ids: string[];
  required_audiences: string[];
  level: number;
}

export interface Linkable {
  /** Canonical article title. */
  title: string;
  /** What the writer is shown and may type. */
  offer: string;
  topicId: string;
}

export interface Prior {
  article_id: string;
  revision_id: string | null;
  title: string;
  summary: string | null;
  body: string | null;
  meta:
    | ({
        aliases?: string[];
        questions?: string[];
        categories?: string[];
        amendments?: Amendment[];
        earlier?: string[];
      } & HumanRecord)
    | null;
  evidence_segment_ids: string[] | null;
  evidence_document_ids: string[] | null;
  created_at: Date | null;
  input_hash: string | null;
  stats: { prompt_version?: string; model?: string; folded_into?: string[]; lists?: string[] } | null;
  status: string;
}

export interface Built {
  title: string;
  summary: string;
  body: string;
  aliases: string[];
  /** Of the aliases, those a passage ties to the subject, with that passage. */
  aliasSources?: SourcedName[];
  /** Clauses as they read before an amendment, cited for the value they gave then (Prior.meta.earlier). */
  earlier?: string[];
  questions: string[];
  categories: string[];
  links: Array<{ target: string; display: string; topicId?: string }>;
  stats: Record<string, unknown>;
  /** What the marks in the body point to. */
  amendments: Amendment[];
  /** The segments the article rests on: the evidence given, plus cited segments kept from the previous revision. */
  ev: Ev[];
  /** Lines written by people that stand in this body, and those whose source changed under them. */
  human?: HumanMeta;
  humanStale?: StaleLine[];
  /** What supports each line, by the line's wording and the passage (compile/claims.ts): kept when the page is. */
  support?: Array<LineSupport & { segment_id: string }>;
}

/**
 * A page that holds lines written by people could not be amended line by line. It is
 * left as it is: writing it anew would discard what those people wrote.
 * `sourcesChanged` is false when there was simply nothing to amend.
 */
export class HumanHold extends Error {
  constructor(public readonly sourcesChanged: boolean) {
    super('the page holds edits made by people and was left as it is');
  }
}
