/**
 * The limits of the knowledge loop (knowledge/): how far new material is read against what is known, how many
 * challenges a day are raised, how long a challenge is talked over. They keep the loop from talking without end and
 * from spending without end: a challenge is raised once by one source for one reason, is talked over for at most
 * three turns and is then settled or left open as it stands, and a change is carried to other content only where the
 * sources and the scope are plain.
 */
export const KNOWLEDGE = {
  /** Claims read against one edition, at the most: those it bears on most plainly first. */
  candidatesMost: 48,
  /** Passages of an edition looked from, at the most (all its changed ones; the longest of a first edition). */
  freshPassagesMost: 40,
  /** Passages of other sources taken as near to each new passage, at the most, and how near they must be. */
  nearPerPassage: 4,
  nearCosine: 0.62,
  /** How near a passage of the new material must be to an open question to be read as its answer. */
  answerCosine: 0.55,
  questionsMost: 12,
  /** Claims judged in one call, and how much of each passage the model is shown. */
  judgePerCall: 6,
  passageChars: 900,
  /** A source of lower authority by more than this replaces or contradicts nothing of a higher one: it is unsure. */
  authorityMargin: 5,
  /** Challenges one edition raises at once, the strongest first; the rest wait their turn (knowledge/upkeep.ts). */
  challengesPerEdition: 5,
  /** Challenges raised in a day at once; beyond that one every so often, those read most first. */
  challengesPerDay: 12,
  beyondAllowanceMs: 2 * 60 * 60 * 1000,
  /** Turns in a challenge: raised, answered, settled. Then it is settled or left open as it stands. */
  rounds: 3,
  /** How long after new material its first turn comes, and how long between turns: a talk, not a burst. */
  firstTurnMs: 30_000,
  turnGapMs: 75_000,
  /** How long apart one agent's turns of a kind would be if all took them in turn (agents/leanings.ts, drawFor). */
  turnEveryMs: 6 * 60 * 60 * 1000,
  /** An edition not yet in the index is looked at again this much later. */
  notIndexedRetryMs: 2 * 60 * 1000,
  /**
   * Pieces of content read for their claims in one round of the patrol (every ten minutes), read most first. They wait
   * behind every other kind of work (BAND.upkeep), so a whole wiki is read within hours and never holds anything up.
   */
  claimsPerRound: 40,
  /** Other content carried to the same conclusion after a challenge, at the most. */
  carryMost: 12,
  /** A challenge with no turn for this long is taken up again, or left open. */
  staleMs: 6 * 60 * 60 * 1000,
} as const;
