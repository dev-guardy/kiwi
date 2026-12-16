/**
 * Claim and citation agree: does the passage a line cites say what the line says? A fixed
 * sample of lines the agents wrote (spread over the pages, the same lines on every run over
 * the same wiki) is put to the configured model as a judge, with the cited passages and nothing
 * else. A line the judge finds unsupported is a failure, with its reason; a line it finds only
 * partly supported is counted and listed, not failed. Every judged line is also listed beside
 * its source for people: a model judging a model's writing (often the same model) is a
 * measurement to read, not a verdict to trust.
 *
 * The judge is a model: its calls are recorded under the purpose `eval.judge` and are not part
 * of the demo's cost. Under the stub model, or with the agents paused, it cannot run, and the
 * check is skipped saying why.
 */
import { createHash } from 'node:crypto';
import { chat, extractJson, modelFor } from '../../llm/client.ts';
import { errorMessage } from '../../util/log.ts';
import { plainText } from './lines.ts';
import { type CheckResult, type Evidence, type JudgeItem, result } from './types.ts';
import { short, type World } from './world.ts';
import { allStatements, judgeItem } from './writing.ts';

/** How many lines are judged, and how many per call. */
export const SAMPLE = 40;
const PER_CALL = 8;
export const JUDGE_PURPOSE = 'eval.judge';

const SYSTEM = `You check a wiki against its sources. For each numbered claim you are given the passages it cites.
Decide whether the passages support the claim as written: its facts, numbers, units, dates, scope (who or where it applies to) and whose view it is.
A claim may be in another language than its passages, may summarise them and may leave things out; it must not add, change or generalise anything.
Each passage comes with the record of its source: its title, who issued it and its date. A claim may say who stated something and when from that record; that part is supported when the record says so.
A claim may come with what stands around it on the page: the header of the table it is a row of, or the table or list it introduces. Read the claim with it: a row means what its header says its columns are, and a line that introduces a table or list ("as follows") is supported when the passages hold what it introduces. Judge the claim, not its surroundings.
Reply with JSON only: {"verdicts":[{"n":1,"verdict":"supported"|"partly"|"unsupported","reason":"one short sentence"}]}.`;

interface Verdict {
  n: number;
  verdict: 'supported' | 'partly' | 'unsupported';
  reason: string;
}

/**
 * The sample: lines written by the agents with at least one citation, taken in turn from each
 * page, each page's lines in an order fixed by their wording (so the same wiki gives the same
 * sample, spread over the whole page rather than its first lines).
 */
function sample(w: World) {
  const byPage = new Map<string, ReturnType<typeof allStatements>>();
  for (const x of allStatements(w)) {
    if (x.s.human || x.s.exempt || x.s.cites.length === 0 || x.s.plain.length < 12) continue;
    if (!x.s.cites.every((id) => w.segments.has(id))) continue;
    byPage.set(x.page.id, [...(byPage.get(x.page.id) ?? []), x]);
  }
  const key = (t: string) => createHash('sha256').update(t).digest('hex');
  const lists = [...byPage.keys()]
    .sort()
    .map((id) => byPage.get(id)!.sort((a, b) => key(a.s.plain).localeCompare(key(b.s.plain))));
  const out: ReturnType<typeof allStatements> = [];
  for (let round = 0; out.length < SAMPLE && lists.some((l) => l.length > round); round++) {
    for (const list of lists) if (list[round] && out.length < SAMPLE) out.push(list[round]!);
  }
  return out;
}

const ROW = /^\s*\|/;
const ITEM = /^\s*(?:[-*+]|\d{1,2}[.)])\s/;
/** Lines of a table or list shown after the line that introduces it. */
const INTRODUCED = 8;

/**
 * What a reader sees with a line and the judge would not: the header of the table a row belongs
 * to ("| 신고 처리 시간 | 12시간 이내 | 48시간 이내 |" says nothing of whose rule each column is),
 * or the table or list a line introduces ("견인료와 보관료는 다음과 같다."), which is what the
 * line's citation stands for. Without them the judge found such lines unsupported on a sound page.
 */
export function surroundings(body: string, line: string): string {
  const lines = body.split('\n');
  const at = lines.findIndex((l) => l.trim() === line.trim());
  if (at < 0) return '';
  if (ROW.test(line)) {
    let top = at;
    while (top > 0 && ROW.test(lines[top - 1]!)) top--;
    return top < at ? `Table header: ${plainText(lines[top]!)}` : '';
  }
  let next = at + 1;
  while (next < lines.length && !lines[next]!.trim()) next++;
  const block: string[] = [];
  for (
    let k = next;
    k < lines.length && block.length < INTRODUCED && (ROW.test(lines[k]!) || ITEM.test(lines[k]!));
    k++
  ) {
    if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[k]!)) block.push(plainText(lines[k]!));
  }
  return block.length ? `Followed on the page by:\n${block.join('\n')}` : '';
}

/**
 * The record of the source a passage is from, as the verifier is shown it with every passage:
 * the title, who issued it, and the date of the version the passage stands in. A line names who
 * said something and when from this record (an opinion or a forecast must); without it the judge
 * found such lines unsupported.
 */
export function sourceRecord(w: World, segmentId: string, documentId: string): string {
  const d = w.documents.get(documentId);
  const versions = (w.versionsOf.get(documentId) ?? []).filter((v) =>
    (w.placed.get(v.id) ?? []).some((p) => p.segment_id === segmentId),
  );
  const v = versions.at(-1);
  const date = v?.issued_date ?? v?.effective_date ?? null;
  const parts = [
    d?.title ? `"${d.title}"` : '',
    d?.issuer ? `issued by ${d.issuer}` : '',
    date ? `dated ${date}` : '',
  ].filter(Boolean);
  return parts.length ? `Source: ${parts.join(', ')}` : '';
}

export async function checkClaims(w: World): Promise<CheckResult> {
  const base = {
    area: 'writing',
    id: 'writing.claims_agree',
    title: 'What a line says is what its citation says',
    meaning: 'model' as const,
  };
  const lines = sample(w);
  if (!lines.length) return result({ ...base, status: 'skipped', summary: 'no cited line written by the agents' });
  const evidence: Evidence[] = [];
  const judge: JudgeItem[] = [];
  let calls = 0;
  try {
    for (let i = 0; i < lines.length; i += PER_CALL) {
      const batch = lines.slice(i, i + PER_CALL);
      const user = batch
        .map((x, k) => {
          const passages = x.s.cites
            .map((id) => w.segments.get(id)!)
            .map((seg) =>
              [sourceRecord(w, seg.id, seg.document_id), `[${seg.label}]`, seg.text.slice(0, 1800)]
                .filter(Boolean)
                .join('\n'),
            )
            .join('\n\n');
          const around = surroundings(x.rev.body, x.s.text);
          return `## Claim ${k + 1}\n${x.s.plain}${around ? `\n\n### Around it on the page\n${around}` : ''}\n\n### Cited passages\n${passages}`;
        })
        .join('\n\n');
      // The verifier's model: the strong one when one is configured, else the writer itself.
      const reply = await chat({
        purpose: JUDGE_PURPOSE,
        model: modelFor('verify'),
        system: SYSTEM,
        user,
        json: true,
        temperature: 0,
        maxTokens: 1200,
      });
      calls++;
      const verdicts = ((extractJson(reply.text) as { verdicts?: Verdict[] } | undefined)?.verdicts ?? []).filter((v) =>
        Number.isInteger(v.n),
      );
      batch.forEach((x, k) => {
        const v = verdicts.find((y) => y.n === k + 1);
        const label = `${short(x.page.title, 40)}: "${short(x.s.plain, 90)}"`;
        if (!v) evidence.push({ label, detail: 'the judge gave no verdict' });
        else
          evidence.push({
            label,
            detail: `${v.verdict}: ${short(v.reason ?? '', 160)}`,
            ok: v.verdict !== 'unsupported',
          });
        judge.push(
          judgeItem(w, x.page, x.s, v ? `judge: ${v.verdict} (${short(v.reason ?? '', 160)})` : 'judge: no verdict'),
        );
      });
    }
  } catch (e) {
    return result({
      ...base,
      status: 'skipped',
      summary: `the judge could not run after ${calls} call(s): ${short(errorMessage(e), 100)}`,
      evidence,
      judge,
    });
  }
  const judged = evidence.filter((e) => e.ok !== undefined);
  const bad = judged.filter((e) => !e.ok).length;
  const partly = evidence.filter((e) => e.detail.startsWith('partly')).length;
  return result({
    ...base,
    status: judged.length === 0 ? 'skipped' : bad ? 'fail' : 'pass',
    summary: `${judged.length - bad}/${judged.length} sampled lines supported by what they cite (${partly} only partly; judged by ${calls} model calls)`,
    evidence,
    judge,
  });
}
