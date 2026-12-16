/**
 * What a check of the evaluation suite reports. Each check says pass, fail or not implemented,
 * with the evidence it looked at, so a reader can see why without running anything.
 *
 *   pass             the product did what the corpus expects
 *   fail             it did not; the evidence says where
 *   not_implemented  the product has no feature to check yet (a relation it does not record)
 *   skipped          the check could not run here (no search engine, the demo stopped at its cost cap)
 */
export type Status = 'pass' | 'fail' | 'not_implemented' | 'skipped';

export interface Evidence {
  /** What was looked at: a file, a page, a query. */
  label: string;
  /** What was found. */
  detail: string;
  /** Whether this piece is in order; undefined for plain information. */
  ok?: boolean;
}

/**
 * A line a person should look at: what the wiki says next to the source passage it rests on.
 * Deterministic checks find these; whether the wording is fair is for people to judge.
 */
export interface JudgeItem {
  page: string;
  line: string;
  source: string;
  sourceLabel: string;
  note: string;
}

export interface CheckResult {
  area: string;
  id: string;
  title: string;
  status: Status;
  /** One line for the table. */
  summary: string;
  evidence: Evidence[];
  judge?: JudgeItem[];
  /**
   * What the check means under the stub model: 'model' checks only mean something with a real
   * model (the stub writes text that is right by construction or not at all).
   */
  meaning: 'deterministic' | 'model';
}

export const result = (r: Omit<CheckResult, 'evidence'> & { evidence?: Evidence[] }): CheckResult => ({
  evidence: [],
  ...r,
});

/** Pass when every piece of evidence is in order, fail otherwise. */
export function fromEvidence(
  base: Omit<CheckResult, 'status' | 'summary' | 'evidence'>,
  evidence: Evidence[],
  summary?: (good: number, all: number) => string,
): CheckResult {
  const judged = evidence.filter((e) => e.ok !== undefined);
  const good = judged.filter((e) => e.ok).length;
  return {
    ...base,
    evidence,
    status: judged.length === 0 ? 'skipped' : good === judged.length ? 'pass' : 'fail',
    summary: summary ? summary(good, judged.length) : `${good}/${judged.length} in order`,
  };
}
