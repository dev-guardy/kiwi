/**
 * The knobs of discovery and of the editorial decision, in one place.
 *
 * How widely the editors look, how often they look at material nobody has looked at, how sure
 * they must be before they write, and whether they rather extend a page than start one are
 * choices, not constants: an administrator may set them for the wiki (setting `ai.discovery`),
 * and an editor profile may set them for its own rounds. Each one changes what the code does,
 * not only what a prompt says, and each has a test that shows the change (test/discover.test.ts).
 *
 * None of them loosens a rule that holds whatever is set: every line of a page cites a passage,
 * a page needs independent sources, a held or refused candidate is not asked again until its
 * evidence changes, and exploration stays inside the collections an administrator allowed.
 */
import { getSetting } from '../settings.ts';

export interface DiscoveryParams {
  /**
   * Exploration breadth: how many seeds a round looks at from each start point, as a multiple of
   * the base counts in discover.ts (LIMITS). 1 looks at about fifteen seeds a round.
   */
  breadth: number;
  /**
   * Unfamiliar material: seeds per round drawn by chance from documents never looked at from any
   * start point. A chance pick only chooses where to look; it ties nothing together by itself.
   */
  unfamiliar: number;
  /**
   * How close two passages must be, as a cosine of their embeddings, for their documents to count
   * as related. Lower looks wider and asks the model about more weak candidates.
   */
  closeness: number;
  /**
   * Assertiveness: the lowest confidence the model may give a new page or an extension for it to
   * be carried out. Below it the candidate is held (and comes back when its evidence changes).
   */
  assertiveness: number;
  /**
   * Extending rather than starting: when an existing page across documents already draws on at
   * least this share of a proposed new page's documents, the proposal becomes an extension of
   * that page. 1 never converts; lower prefers extending.
   */
  extendOverlap: number;
  /** Independent sources (documents that are not copies or editions of each other) a new page needs. Never below 2. */
  minSources: number;
  /** Candidates asked about per round, and per model call. */
  candidates: number;
  batch: number;
  /** Minutes between rounds at the least; a round also waits for a quiet moment (editorial.ts, queueDiscovery). 0 stops discovery. */
  everyMinutes: number;
}

export const DEFAULT_PARAMS: DiscoveryParams = {
  breadth: 1,
  unfamiliar: 1,
  // Measured on the development corpus (400 passages, each with its ten nearest passages of other
  // documents): between documents of one collection the median was 0.74, and 59% of such pairs
  // reach 0.72; between analyst reports and public regulations no pair passed 0.67.
  closeness: 0.72,
  assertiveness: 0.6,
  extendOverlap: 0.75,
  minSources: 2,
  candidates: 8,
  batch: 4,
  everyMinutes: 180,
};

const RANGE: Record<keyof DiscoveryParams, [number, number]> = {
  breadth: [0, 10],
  unfamiliar: [0, 10],
  closeness: [0.5, 0.98],
  assertiveness: [0, 1],
  extendOverlap: [0, 1],
  minSources: [2, 10],
  candidates: [0, 100],
  batch: [1, 10],
  everyMinutes: [0, 10080],
};

const INTEGER = new Set<keyof DiscoveryParams>(['unfamiliar', 'minSources', 'candidates', 'batch', 'everyMinutes']);

/** Values within range, missing or broken ones taken from `base`. Pure. */
export function cleanParams(raw: unknown, base: DiscoveryParams = DEFAULT_PARAMS): DiscoveryParams {
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  for (const key of Object.keys(RANGE) as Array<keyof DiscoveryParams>) {
    const v = Number(given[key]);
    if (given[key] === undefined || given[key] === null || !Number.isFinite(v)) continue;
    const [lo, hi] = RANGE[key];
    const clamped = Math.min(hi, Math.max(lo, v));
    out[key] = INTEGER.has(key) ? Math.round(clamped) : clamped;
  }
  return out;
}

export const DISCOVERY_KEY = 'ai.discovery';

/** What an administrator set for the wiki, over the defaults. An editor profile passes its own over these. */
export async function discoveryParams(override?: Partial<DiscoveryParams>): Promise<DiscoveryParams> {
  const wiki = cleanParams(await getSetting<unknown>(DISCOVERY_KEY, null));
  return override ? cleanParams(override, wiki) : wiki;
}
