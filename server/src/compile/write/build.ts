/**
 * One version of a page built from its evidence: written or amended, verified, its coverage patched and its lead
 * repaired, ready to be published (publish.ts).
 */

import { report } from '../../agents/activity.ts';
import type { WriterStyle } from '../../agents/params.ts';
import { config } from '../../config.ts';
import { prompts, words } from '../../content/index.ts';
import { writerModel } from '../../llm/client.ts';
import { isFigureText } from '../../segment/segmenter.ts';
import { isTallyText } from '../../tables/tally.ts';
import { withoutGuessedCurrency } from '../../util/currency.ts';
import { errorMessage, log } from '../../util/log.ts';
import { estimateTokens, listingLike, normName, sourceAndPassage } from '../../util/text.ts';
import { definedBeside, rowLabels, type SourcedName, tiedNames } from '../aliases.ts';
import {
  type Amendment,
  carryMarks,
  embedFigures,
  markAmendments,
  mendTables,
  support,
  withoutMarks,
  withoutQuoteSection,
} from '../amend.ts';
import {
  addStats,
  attributionsOf,
  type ClaimStats,
  emptyStats,
  finalSupport,
  gateClaims,
  type Held,
  hasContact,
  type LineSupport,
  rekey,
  titleOnly,
  withoutContactEmbeds,
  withoutContactLines,
} from '../claims.ts';
import { type HumanMeta, lineKey, type StaleLine, standing, standingStale } from '../human.ts';
import { leadOnce } from '../lead-once.ts';
import {
  citedIds,
  extractLinks,
  isTombstone,
  joinSections,
  localizeCitations,
  MARK,
  markIds,
  numberHaystack,
  resolveIn,
  sections,
  units,
} from '../markup.ts';
import { asInputs, type CitedPassage, countedIn, missingFigures } from '../numbers.ts';
import { AMEND_VERSION, promptVersion } from '../prompts.ts';
import { outdatedRestatements } from '../restated.ts';
import {
  foldThin,
  leadFromBody,
  rowsSaidAgain,
  type Settled,
  settleLeadRepeats,
  shapeOf,
  withoutEmptyHeadings,
  withoutLoneItems,
  withoutRepeatedLines,
  withoutTitle,
} from '../shape.ts';
import { writtenOtherwise } from '../stated.ts';
import { acrossDocuments } from '../synthesis.ts';
import { unspoken } from '../unspoken.ts';
import { withWhole } from '../whole.ts';
import { type AmendContext, amendDraft } from './amend.ts';
import { callWriter, forLaterCheck, type Gap } from './calls.ts';
import {
  COVER_ROUNDS,
  carriedBy,
  findGaps,
  linesCarried,
  lostIn,
  patchCoverage,
  SHOWN_BELOW,
  withoutBareNames,
} from './carried.ts';
import { opensWithYear } from './dated.ts';
import { withoutNoDifference } from './differences.ts';
import { docFacts, numberSource, PAGE_GROUP, renderEvidence, writtenOut, yearOfSentence } from './evidence.ts';
import { leadRepeatsBody, leaveToLead, repairLead } from './lead.ts';
import {
  CITE,
  exempt,
  goneWithTheirList,
  hardNumbers,
  inheritCites,
  inText,
  linesOfHeadings,
  placeEmbeds,
  showOnce,
  standingOf,
  tidy,
  withoutSentences,
} from './lines.ts';
import { rewriteLinks } from './linkables.ts';
import { pageCode } from './page-code.ts';
import { withRelated } from './related.ts';
import { type Built, type DocInfo, type Ev, HumanHold, type Linkable, type Prior, type Topic } from './types.ts';
import { settleCounts } from './unit-rows.ts';
import { type VerifyNote, verify } from './verify.ts';

/** A line that shows a passage whole. */
const EMBEDDED = /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/;

export async function build(
  topic: Topic,
  title: string,
  intro: string,
  ev: Ev[],
  docs: Map<string, DocInfo>,
  offered: Linkable[],
  pins: string[],
  prior: Prior | undefined,
  changedIds: Set<string>,
  fixedAliases: string[],
  taskId: string,
  amendCtx?: AmendContext,
  /** Lines of the previous revision that people wrote. With these the page is amended or left alone, never written anew. */
  human?: HumanMeta,
  /** What the writer is told of the whole document (compile/context.ts, memoBackground). Not a source, and not an input of the page. */
  background = '',
  /** How the agent writes (agents/params.ts, writerStyle): reader level, length, wording. Null: as without profiles. */
  style: WriterStyle | null = null,
): Promise<Built> {
  const humanKeys = new Set((human?.lines ?? []).map((l) => l.h));
  // Code stands aside while the page is written and checked, as lines of one token each (page-code.ts).
  const quotable = (e: Ev) => !docs.get(e.document_id)?.kept;
  const code = pageCode([...ev, ...(amendCtx?.retained ?? [])].filter(quotable), [
    ...(amendCtx?.changes ?? []).flatMap((c) => (c.from ? [c.from] : [])),
    ...(amendCtx?.earlier ?? []),
  ]);
  const isHuman = (l: string) =>
    humanKeys.size > 0 && (humanKeys.has(lineKey(l)) || code.linesOf(l).some((x) => humanKeys.has(lineKey(x))));
  const sameRecipe =
    prior?.stats?.prompt_version === promptVersion(topic.kind) && prior?.stats?.model === writerModel();
  const changes = amendCtx?.changes ?? [];
  const priorLines = prior?.body ? withoutQuoteSection(code.hold(prior.body)).split('\n') : [];
  const priorLineSet = new Set(priorLines.filter((l) => l.trim()));

  // An article in good standing whose sources changed in a few places is amended, not rewritten.
  let amended: Awaited<ReturnType<typeof amendDraft>> | undefined;
  // (The writer's recipe and the page's standing do not matter to a page people edited: the alternative is not on offer.)
  if (
    amendCtx &&
    prior?.body &&
    (human || (sameRecipe && prior.status === 'published')) &&
    topic.kind !== 'changes' &&
    changes.length > 0 &&
    changes.length <= 40
  ) {
    const froms = new Set(changes.flatMap((c) => (c.from ? [c.from.id] : [])));
    const all = units(priorLines.join('\n'));
    const affected = all.filter((u) => u.cites.some((id) => froms.has(id))).length;
    if (human || affected <= Math.max(8, all.length * 0.6)) {
      try {
        report('amending');
        amended = await amendDraft(
          title,
          prior,
          priorLines,
          [...ev, ...amendCtx.retained],
          changes,
          docs,
          offered,
          taskId,
          isHuman,
          code,
          amendCtx.notes,
          amendCtx.earlier,
        );
        // The clauses as they read before, where the page now cites them for an earlier value: checked like any other source.
        const citesNow = new Set(citedIds(`${amended.summary ?? ''}\n${amended.applied.lines.join('\n')}`));
        const before = [
          ...changes.flatMap((c): Ev[] =>
            c.from
              ? [
                  {
                    id: c.from.id,
                    document_id: c.document_id,
                    label: c.from.label,
                    path: [],
                    text: c.from.text,
                    shown: c.from.text,
                    tokens: estimateTokens(c.from.text),
                    role: 'old',
                    change: c.kind === 'removed' ? 'removed' : 'modified',
                  },
                ]
              : [],
          ),
          ...amendCtx.earlier,
        ];
        const known = new Set([...ev, ...amendCtx.retained].map((e) => e.id));
        ev = [
          ...ev,
          ...amendCtx.retained,
          ...new Map(before.filter((e) => citesNow.has(e.id) && !known.has(e.id)).map((e) => [e.id, e])).values(),
        ];
      } catch (e) {
        // With people's lines at stake the failure is the task's, to be tried again: there is no fallback to fall to.
        if (human) throw e;
        log.warn('amending failed; writing the article anew', { topic: topic.id, error: errorMessage(e) });
      }
    }
  }
  if (human && !amended) throw new HumanHold(changes.length > 0 || !amendCtx);
  const mode = amended ? 'amend' : 'write';

  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  // What is known of each document beside its passages: its title, number and date, and who issued it when (compile/claims.ts).
  // Of a source that is not shown, its date alone: nothing on the page is held to say whose it is.
  const attributions = await attributionsOf(
    new Map([...docs].flatMap(([id, d]) => (d.kept ? [] : [[id, { issuer: d.issuer, issued: d.issued }]]))),
  );
  const isKept = (e: Pick<Ev, 'document_id'>) => !!docs.get(e.document_id)?.kept;
  const facts = new Map(
    [...docs].map(([id, d]) => [id, [...docFacts(d), attributions.get(id)?.date ?? ''].filter(Boolean)]),
  );
  const allText = [
    ...ev.map((e) => numberHaystack([numberSource(e)], e.comma)),
    numberHaystack([...facts.values()].flat()),
  ].join('\n');
  const inItsMoney = withoutGuessedCurrency([
    title,
    ...ev.map((e) => e.text),
    ...[...docs.values()].map((d) => d.title),
  ]);
  const carried = new Set<string>();
  let body: string;
  let summary: string;
  let meta: { aliases: string[]; questions: string[]; categories: string[] };
  if (amended) {
    // A block whose passage changed is shown as it reads now, and one that no passage has any more is not.
    body = tidy(amended.applied.lines.flatMap((l) => (isHuman(l) ? [l] : code.renewed(l))).join('\n'));
    summary = amended.summary ?? '';
    if (human?.summary) {
      // A lead paragraph a person wrote keeps its words; its citations follow their clauses.
      const movedTo = new Map(
        changes.filter((c) => c.kind === 'modified' && c.from && c.to).map((c) => [c.from!.id, c.to!.id]),
      );
      const gone = new Set(changes.filter((c) => c.kind === 'removed' && c.from).map((c) => c.from!.id));
      summary = (prior?.summary ?? '').replace(/\[@([a-z0-9_]+)\]/g, (m, id: string) =>
        movedTo.has(id) ? `[@${movedTo.get(id)}]` : gone.has(id) ? '' : m,
      );
      amended.summaryChanged = false;
    }
    meta = {
      aliases: prior?.meta?.aliases ?? [],
      questions: prior?.meta?.questions ?? [],
      categories: prior?.meta?.categories ?? [],
    };
  } else {
    // What the writer reads, after the sources and what it is asked to do with them.
    const parts = [prompts.writer.page(title, intro)];
    if (background) parts.push(background);
    // Said only when there are pictures among the sources, so that pages without any are written exactly as before.
    const figures = ev.flatMap((e, i) => (e.role !== 'old' && isFigureText(e.text) ? [`S${i + 1}`] : []));
    if (figures.length) parts.push(prompts.evidence.figures(figures.join(', ')));
    // Likewise what a register comes to, whose rows are not written out.
    const tallies = ev.flatMap((e, i) => (e.role !== 'old' && !e.lists && isTallyText(e.text) ? [`S${i + 1}`] : []));
    if (tallies.length) parts.push(prompts.evidence.tallies(tallies.join(', ')));
    // Likewise a list of people, who are looked up one by one.
    const lists = ev.flatMap((e, i) => (e.role !== 'old' && e.lists ? [`S${i + 1}`] : []));
    if (lists.length) parts.push(prompts.evidence.people(lists.join(', ')));
    // Likewise messages people wrote one another, which are told by what they came to.
    const talks = ev.flatMap((e, i) => (e.role !== 'old' && e.talk ? [`S${i + 1}`] : []));
    if (talks.length) parts.push(prompts.evidence.talks(talks.join(', ')));
    // Likewise passages from elsewhere in the same document.
    const elsewhere = ev.flatMap((e, i) => (e.context ? [`S${i + 1}`] : []));
    if (elsewhere.length) parts.push(prompts.evidence.context(elsewhere.join(', ')));
    // And passages of other sources that the page's own lead to.
    const linked = ev.flatMap((e, i) => (e.linked ? [`S${i + 1}`] : []));
    if (linked.length) parts.push(prompts.evidence.linked(linked.join(', ')));
    // And passages of a document correcting one of the sources.
    const correcting = ev.flatMap((e, i) => (e.corrects ? [`S${i + 1}`] : []));
    if (correcting.length) parts.push(prompts.evidence.corrections(correcting.join(', ')));
    const restating = ev.flatMap((e, i) =>
      e.restates && ev.some((x) => x.id === e.restates!.clause) ? [`S${i + 1}`] : [],
    );
    if (restating.length) parts.push(prompts.evidence.restated(restating.join(', ')));
    if (offered.length) parts.push(prompts.writer.linkable(offered.map((l) => `- ${l.offer}`).join('\n')));
    if (pins.length) parts.push(prompts.writer.instructions(pins.map((p) => `- ${p}`).join('\n')));
    // Only for an agent that writes otherwise than the middle choices: pages written as before read the same request.
    if (style)
      parts.push(
        prompts.writer.style(
          [
            prompts.writer.styleReader[style.reader] ?? '',
            prompts.writer.styleLength[style.length] ?? '',
            style.note ? prompts.writer.styleNote(style.note) : '',
          ].filter(Boolean),
        ),
      );
    // What was written of a source before it was found to list people tells them one after another, or counts its columns
    // (people/listed.ts): it is neither shown to the writer nor kept.
    const listedThen = new Set(prior?.stats?.lists ?? []);
    const newlyListed = new Set(ev.flatMap((e) => (e.lists && !listedThen.has(e.id) ? [e.id] : [])));
    const asItStood =
      prior?.body && topic.kind !== 'changes'
        ? standingOf(prior.body, (id) => numberOf.has(id) && !newlyListed.has(id))
        : '';
    if (asItStood) {
      const changed = ev.filter((e) => changedIds.has(e.id)).map((e) => `S${numberOf.get(e.id)}`);
      parts.push(
        prompts.writer.prior(
          changed,
          localizeCitations(asItStood, (id) => numberOf.get(id)),
        ),
      );
    }

    report('writing');
    const draft = await callWriter(topic.kind, renderEvidence(ev, docs), parts, taskId, config.compile.verify ? 1 : 0);
    body = resolveIn(code.settle(draft.body.replace(/^#\s+.*\n/, ''), ev).replace(MARK, ''), ev).text;
    summary = resolveIn(draft.summary, ev).text;
    const texts = ev.map((e) => e.text);
    body = code.placed(inItsMoney(rewriteLinks(body, offered, texts)), isHuman).text;
    summary = inItsMoney(rewriteLinks(summary, [], texts));
    meta = { aliases: draft.aliases, questions: draft.questions, categories: draft.categories };

    // Sections whose sources did not change are kept exactly as they were published.
    if (prior?.body && sameRecipe && topic.kind !== 'changes') {
      const before = new Map(sections(code.hold(prior.body)).map((s) => [s.heading, s]));
      const now = sections(body);
      for (const s of now) {
        const old = s.heading ? before.get(s.heading) : undefined;
        // A section that took in a sentence whose heading was folded away is not what the writer wrote
        // under this heading; carried over, the sentence would stand twice.
        if (!old || prior.stats?.folded_into?.includes(s.heading)) continue;
        const a = citedIds(s.text).sort();
        const b = citedIds(old.text).sort();
        if (a.length === 0 || a.join() !== b.join() || a.some((id) => changedIds.has(id) || !numberOf.has(id)))
          continue;
        if (a.some((id) => newlyListed.has(id))) continue;
        s.text = old.text;
        carried.add(s.heading);
      }
      body = joinSections(now);
    }
  }

  // Lines that stand as published: they were checked when they were written, and their sources have not changed.
  // A line a person wrote stands too, whatever it cites: it is theirs to answer for, not the verifier's to judge.
  const carriedOf = (ls: string[]): Set<number> =>
    amended
      ? new Set(ls.flatMap((l, i) => (priorLineSet.has(l) || isHuman(l) ? [i] : [])))
      : linesOfHeadings(ls, carried);

  // First check: every line against the segments it cites.
  // (An amended page keeps its lines as they stand: they are compared with the page before, and some are people's.)
  const labelOf = new Map(ev.map((e) => [e.id, e.label]));
  // Tables are given their shape first: a table copied from a passage without the rule under its
  // header is no table yet, and its rows could not be found to give them their passage.
  let lines = amended
    ? body.split('\n')
    : settleCounts(
        inheritCites(settleCounts(mendTables(placeEmbeds(body.split('\n'), (id) => labelOf.get(id))), ev), ev),
        ev,
      );
  // A passage the writer showed whole where it was to write it (writtenOut) is taken out, and is then owed as any
  // passage left out is: what the page still does not say is asked for (gapsOf, patchCoverage), and only what it
  // will not say is shown whole, under the page, as left out (toQuote). An overview's passage standing for one of
  // its document's pages is taken out the same way: showing it tells a reader nothing the page does not, and leaves
  // the page unintroduced.
  const standsFor = new Set(ev.filter((e) => e.group?.startsWith(PAGE_GROUP)).map((e) => e.id));
  // A passage of a source that is not shown is never shown whole, whatever it is: its rules and tables are written.
  if (!amended || ev.some(isKept)) {
    const byIdEv = new Map(ev.map((e) => [e.id, e]));
    const rewritten = (e: Ev) =>
      !amended && topic.kind !== 'changes' && (standsFor.has(e.id) || (e.role !== 'old' && writtenOut(e)));
    lines = lines.filter((l) => {
      const shown = EMBEDDED.exec(l);
      if (!shown || isHuman(l)) return true;
      const e = byIdEv.get(shown[1]!);
      return !(e && (isKept(e) || rewritten(e)));
    });
  }
  // The passages the writer chose to show; the others on the finished page were put there by a check.
  const shownByWriter = new Set(lines.flatMap((l) => EMBEDDED.exec(l)?.[1] ?? []));
  let vstats: ClaimStats = emptyStats();
  let notes: VerifyNote[] = [];
  // What supports each line, by its wording, and the lines taken out for want of support (compile/claims.ts).
  const claimed = new Map<string, LineSupport>();
  const claimHeld: Held[] = [];
  /** Lines put on the page by code, in the words of a passage: they stand on those. */
  const standOn = (put: ReadonlyArray<{ line: string; id: string; quote: string }>) => {
    for (const { line, id, quote } of put) {
      const key = lineKey(line);
      if (key && !claimed.has(key))
        claimed.set(key, { key, kind: 'fact', verdict: 'ok', quotes: [{ segment_id: id, quote }] });
    }
  };
  let checkedSummary: string | null = summary || null;
  if (config.compile.verify) {
    // An amended article is checked where it was touched, against the sources those lines cite and the ones that changed.
    const skip = carriedOf(lines);
    const focus = new Set([
      ...changes.flatMap((c) => (c.to ? [c.to.id] : [])),
      ...lines.flatMap((l, i) => (skip.has(i) ? [] : citedIds(l))),
      ...citedIds(summary),
    ]);
    const vEv = amended ? ev.filter((e) => focus.has(e.id)) : ev;
    const v = await verify(
      lines,
      summary,
      vEv,
      docs,
      skip,
      taskId,
      amended ? amended.summaryChanged && !!summary : true,
    );
    vstats = v.stats;
    notes = v.notes;
    for (const [k, x] of v.support) claimed.set(k, x);
    claimHeld.push(...v.held);
    checkedSummary = v.summary;
    lines = v.lines.filter((l): l is string => l !== null);
  }
  body = lines.join('\n');

  // Coverage: what the sources say and the article, after checking, does not.
  const groups = new Map<string, Ev[]>();
  for (const e of ev) if (e.group) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  const uncovered = (text: string) => {
    const cited = new Set(citedIds(text));
    return [...groups.values()].filter((g) => !g.some((e) => cited.has(e.id)));
  };
  // A section owes every line of its passages, and an overview every line of those it holds (they are on no other
  // page); to each page of its document an overview owes a mention, as the other kinds owe their sources.
  const ownLines = (e: Ev) => !!e.group && !e.group.startsWith(PAGE_GROUP);
  const mentions = (text: string): Gap[] =>
    uncovered(text).map((g) => ({
      ev: g[0]!,
      lines: [],
      covered: 0,
      ...(ownLines(g[0]!) ? {} : { brief: true as const }),
    }));
  const gapsOf = (written: string): Gap[] => {
    // A block of code carries what its passage says as a cited line does.
    const text = code.told(written);
    if (topic.kind === 'section')
      return findGaps(
        text,
        checkedSummary ?? '',
        ev.filter((e) => e.group),
      );
    if (topic.kind !== 'doc') return mentions(text);
    return [
      ...findGaps(text, checkedSummary ?? '', ev.filter(ownLines)),
      ...mentions(text).filter((g) => !ownLines(g.ev)),
    ];
  };
  // A clause a person's line cites is covered the way that person chose to cover it. Adding the clause's own
  // wording beside their line, or quoting it under the page, would put back what they rewrote.
  const theirs = (text: string) =>
    new Set(human ? text.split('\n').flatMap((l) => (isHuman(l) ? citedIds(l) : [])) : []);
  // Amending answers for what changed. What the article lacked before, it was already given its chance to add.
  const stillOwed = (text: string): Gap[] => {
    if (topic.kind === 'changes') return [];
    const found = gapsOf(text);
    if (!amended) return found;
    const now = new Set(changes.flatMap((c) => (c.to ? [c.to.id] : [])));
    const kept = theirs(text);
    return found.filter((g) => now.has(g.ev.id) && !kept.has(g.ev.id));
  };
  // A section of an overview that names its page and says nothing of it is a mention not made (withoutBareNames).
  const named =
    topic.kind === 'doc' && !amended && !human
      ? withoutBareNames(body, new Map(ev.filter((e) => standsFor.has(e.id)).map((e) => [e.id, e])), title)
      : undefined;
  if (named) body = named.body;
  // Code a passage shows is shown, and not told of (page-code.ts).
  const showCode = (text: string): string => {
    if (topic.kind !== 'section' && topic.kind !== 'doc') return text;
    const now = new Set(changes.flatMap((c) => (c.to ? [c.to.id] : [])));
    const kept = theirs(text);
    const shown = code.completed(
      text,
      ev.filter((e) => ownLines(e) && e.role !== 'old' && !e.talk && (!amended || now.has(e.id)) && !kept.has(e.id)),
    );
    standOn(shown.put);
    // An amended page keeps its paragraphs as they are.
    if (amended) return shown.text;
    const placed = code.placed(shown.text, isHuman);
    for (const { line, parts } of placed.cut) {
      const stands = claimed.get(lineKey(line));
      for (const key of parts.map(lineKey))
        if (stands && key && !claimed.has(key)) claimed.set(key, { ...stands, key });
    }
    return placed.text;
  };
  body = showCode(body);
  let gaps = stillOwed(body);
  const patched = gaps.length;
  // What is left out is asked for, and asked for again while asking brings more of it in (COVER_ROUNDS at most):
  // one request of forty lines comes back with thirty, and the ten are asked for by themselves.
  let patchRounds = 0;
  while (gaps.length && patchRounds < COVER_ROUNDS) {
    patchRounds++;
    let added = false;
    try {
      // A page on one subject across sources owes each source what it says of that subject, not all it says (prompts.patch).
      const p = await patchCoverage(
        body,
        gaps,
        ev,
        taskId,
        code,
        topic.kind === 'concept' ? { name: topic.name, aliases: meta.aliases } : undefined,
      );
      if (p.added.size) {
        added = true;
        // What the patch wrote is placed as a draft is: a passage shown whole stands on a line of its own.
        const placed = new Set<string>();
        lines = rewriteLinks(
          p.body,
          offered,
          ev.map((e) => e.text),
        )
          .split('\n')
          .flatMap((l) => {
            const out = placeEmbeds([l], (id) => labelOf.get(id));
            if (!p.added.has(l)) return out;
            const added = out.map(inItsMoney);
            for (const o of added) if (o.trim()) placed.add(o);
            return added;
          });
        p.added = placed;
        if (config.compile.verify) {
          // Second check, on the added lines only.
          const others = new Set<number>();
          for (const [i, l] of lines.entries()) if (!p.added.has(l)) others.add(i);
          // Against the passages the added lines were written from and cite; the rest of the
          // sources was read once already for the lines that stand (and costs little where it is kept: forLaterCheck).
          const about = new Set([
            ...gaps.map((g) => g.ev.id),
            ...lines.flatMap((l) => (p.added.has(l) ? citedIds(l) : [])),
          ]);
          const v = await verify(lines, '', forLaterCheck(ev, docs, about), docs, others, taskId, false);
          // A line written to cover a passage stands on what the passage states. One whose only
          // support is the title of its source was made up from the title (claims.ts, titleOnly).
          const source = new Map(ev.map((e) => [e.id, e.document_id]));
          const titleOf = (id: string) => docs.get(source.get(id) ?? '')?.title;
          v.lines = v.lines.map((l, i) => {
            if (l === null || others.has(i)) return l;
            const s = v.support.get(lineKey(l));
            if (!s || !titleOnly(s.quotes, titleOf)) return l;
            v.support.delete(lineKey(l));
            v.stats.unquoted++;
            v.held.push({ why: 'title_only', line: l.replace(CITE, '').slice(0, 200) });
            return null;
          });
          addStats(vstats, v.stats);
          notes.push(...v.notes);
          for (const [k, x] of v.support) claimed.set(k, x);
          claimHeld.push(...v.held);
          lines = v.lines.filter((l): l is string => l !== null);
        }
        body = lines.join('\n');
      }
    } catch (e) {
      log.warn('coverage patch failed', { topic: topic.id, error: errorMessage(e) });
      break;
    }
    if (!added) break;
    const left = stillOwed(body);
    const better = lostIn(left) < lostIn(gaps);
    gaps = left;
    if (!better) break;
  }
  if (named) body = named.put(body);
  if (patched) body = showCode(body);

  // What code decides of the lines the verifier passed (compile/claims.ts): a computed value worked
  // out again, every number found in the passages its line cites and not resting on one read in
  // doubt, an opinion or a forecast given who said it and when, no personal contact details.
  const standingLines = carriedOf(body.split('\n'));
  const gatePassages = new Map(
    ev.map((e) => [
      e.id,
      {
        id: e.id,
        document_id: e.document_id,
        label: e.label,
        text: numberSource(e),
        untrusted: e.untrusted,
        comma: e.comma,
      },
    ]),
  );
  /** The figures of a text found neither in the passages it cites nor in what is known of their sources: the gate's own test. */
  const uncitedFigures = (text: string): string[] => {
    const cited: CitedPassage[] = citedIds(text).flatMap((id) => gatePassages.get(id) ?? []);
    return missingFigures(
      text,
      cited,
      [...new Set(cited.map((p) => p.document_id))].flatMap((d) => facts.get(d) ?? []),
    );
  };
  const gated = gateClaims({
    body,
    summary: checkedSummary ?? '',
    title,
    passages: gatePassages,
    attributions,
    about: facts,
    claimed,
    keep: (n) => standingLines.has(n),
    keepSummary: !!human?.summary,
  });
  // What the checks took out of a table (a row's words, its header) leaves its rows as pieces: they are given the
  // table's shape again, or taken out where they say nothing (compile/amend.ts, mendTables).
  body = mendTables(gated.body.split('\n')).join('\n');
  checkedSummary = gated.summary || null;
  rekey(claimed, gated.rekeyed);
  claimHeld.push(...gated.held);

  // A value a passage repeats from before its clause was amended, still given as if it held (compile/restated.ts).
  const outdated = outdatedRestatements(
    body.split('\n'),
    ev.flatMap((e) => (e.restates ? [{ passage: e.id, ...e.restates }] : [])),
    isHuman,
  );
  if (outdated.taken.length) body = outdated.lines.join('\n');

  // The rules that hold whatever the models said.
  lines = body.split('\n');
  const carriedLines = carriedOf(lines);
  let uncited = 0;
  let badNumbers = 0;
  // What was removed and why, kept with the revision so a reviewer can see what the rules cost.
  const droppedLines: Array<{ why: 'uncited' | 'number' | 'picture'; numbers?: string[]; line: string }> = [];
  let offPicture = 0;
  const figureText = new Map(ev.filter((e) => isFigureText(e.text)).map((e) => [e.id, `${e.label} ${e.text}`]));
  const counted = countedIn(ev.map((e) => e.text));
  const otherwise = writtenOtherwise([{ text: allText }]);
  const inventedIn = (text: string): string[] =>
    hardNumbers(asInputs(text)).filter(
      (n) => !inText(n, allText) && !counted(text, n) && !otherwise(asInputs(text), n),
    );
  const drop = new Set<number>();
  for (const u of units(body)) {
    if (carriedLines.has(u.line)) continue;
    if (u.cites.length === 0) {
      if (!exempt(u.text, lines[u.line + 1])) {
        drop.add(u.line);
        uncited++;
        if (droppedLines.length < 30) droppedLines.push({ why: 'uncited', line: u.text.slice(0, 200) });
      }
      continue;
    }
    // A number with a unit that occurs nowhere in the sources was invented.
    const invented = inventedIn(u.text);
    if (invented.length) {
      const rest = withoutSentences(lines[u.line]!, (sentence) => !inventedIn(sentence).length);
      if (rest === null) drop.add(u.line);
      else lines[u.line] = rest;
      badNumbers++;
      if (droppedLines.length < 30)
        droppedLines.push({
          why: 'number',
          numbers: invented.slice(0, 6),
          line: u.text.replace(CITE, '').slice(0, 200),
        });
      continue;
    }
    // A line that rests on pictures alone must say what the pictures were read to show. One whose words are
    // hardly found there was written from somewhere else (the topic's description, the title) and pinned on a picture.
    const pictures = u.cites.map((id) => figureText.get(id));
    if (
      pictures.every((t) => t !== undefined) &&
      !exempt(u.text, lines[u.line + 1]) &&
      support(u.text, pictures.join(' ')) < 0.3
    ) {
      drop.add(u.line);
      offPicture++;
      if (droppedLines.length < 30) droppedLines.push({ why: 'picture', line: u.text.replace(CITE, '').slice(0, 200) });
    }
  }
  // The summary is held to the same standard as the body, before what the page still does not say is counted: a
  // passage told in a lead that then went was owed by nobody, and the page left it out without a word.
  if (human?.summary) checkedSummary = summary;
  else if (checkedSummary) {
    const sound = withoutSentences(checkedSummary, (sentence) => !inventedIn(sentence).length);
    checkedSummary = sound && citedIds(sound).length ? sound : null;
  }
  for (const i of goneWithTheirList(lines, drop)) if (!carriedLines.has(i)) drop.add(i);
  body = tidy(lines.filter((_, i) => !drop.has(i)).join('\n'));
  // A section on what sources say differently that has no difference to tell of (write/differences.ts).
  if (topic.kind === 'concept') {
    const sources = new Map(ev.map((e) => [e.id, e.document_id]));
    const documentOf = (id: string) => sources.get(id);
    body = await withoutNoDifference(body, { title, taskId, theirs: isHuman, documentOf });
  }
  // A list item that says again what a row of a table beside it says (compile/shape.ts).
  const saidAgain = rowsSaidAgain(body, isHuman);
  body = saidAgain.body;

  // A heading over a single sentence is taken away, after every check that can take a line out
  // (compile/shape.ts). Not on a page people edited, and not on an amended one: their headings
  // are the ones readers and editors already know.
  if (!human && !amended) body = withoutTitle(body, title);
  const drafted = shapeOf(body);
  let folded: ReturnType<typeof foldThin> = { body, folded: [], into: [] };
  if (!human && !amended) {
    folded = foldThin(body);
    body = folded.body;
  }

  // A segment that is still missing, or mostly missing, is quoted instead of paraphrased.
  let quoted = 0;
  // Figures the page speaks of are shown where it speaks of them, whether or not the writer thought to.
  const figureIds = new Set(ev.filter((e) => e.role !== 'old' && isFigureText(e.text) && !isKept(e)).map((e) => e.id));
  if (figureIds.size && topic.kind !== 'changes') body = embedFigures(body.split('\n'), figureIds).join('\n');

  if (topic.kind === 'changes') {
    const missing = uncovered(code.told(body)).filter((g) => !g.some(isKept));
    quoted = missing.length;
    if (missing.length) {
      const rows = missing.map((g) => {
        const e = g.find((x) => x.role === 'new') ?? g[0]!;
        return `${words.changed(e.label, e.change ?? 'modified')}[@${e.id}]`;
      });
      body = `${body}\n\n## ${words.heading.otherChanges}\n\n${rows.join('\n')}`;
    }
  } else {
    const kept = theirs(body);
    gaps = gapsOf(body).filter((g) => !kept.has(g.ev.id));
    // A page the overview still says nothing of is not quoted in its place: the page itself is where its passage is read.
    // Nor is an index or a table of contents: it says where things are, not what they say, and read out of its columns
    // it is scraps of words and page numbers.
    const toQuote = gaps.filter(
      (g) =>
        g.covered < SHOWN_BELOW &&
        !g.ev.group?.startsWith(PAGE_GROUP) &&
        !listingLike(g.ev.text) &&
        // Messages a page says nothing of are greetings and the like, or were passed over as nothing to tell.
        !g.ev.talk &&
        // Shown whole or named, a passage would lead to a source that is not shown: what the page could not say stays unsaid.
        !isKept(g.ev),
    );
    quoted = toQuote.length;
    const fresh: string[] = [];
    if (toQuote.length) {
      // A page of one document shows the passage under its box alone; a page across documents says whose it is.
      const ofOne = topic.kind === 'section' || topic.kind === 'doc';
      const named = (g: Gap) => sourceAndPassage(docs.get(g.ev.document_id)?.title ?? '', g.ev.label);
      // A page on one subject across sources lists a source it could say nothing of the subject from, and does not
      // print it: whole, an article about something else stood under the page of a man it named once.
      const listed = topic.kind === 'concept';
      const lines = toQuote.map((g) => {
        // A passage of the page's own document is named by its box (the label and the page it is on): said once.
        if (ofOne) return `{{원문:${g.ev.id}}}`;
        if (!listed) return `**${named(g)}**\n\n{{원문:${g.ev.id}}}`;
        const d = docs.get(g.ev.document_id);
        const whose = [d?.issuer?.trim(), d?.issued].filter(Boolean).join(', ');
        return `- ${named(g)}${whose ? ` (${whose})` : ''}[@${g.ev.id}]`;
      });
      if (listed) fresh.push(...lines);
      else body = `${body}\n\n## ${ofOne ? words.heading.quoted : words.heading.related}\n\n${lines.join('\n\n')}`;
    }
    if (topic.kind === 'concept') {
      const passages = new Map(ev.map((e) => [e.id, e]));
      body = await withRelated(body, fresh, {
        title,
        taskId,
        theirs: isHuman,
        passage: (id) => {
          const e = passages.get(id);
          return e && { name: sourceAndPassage(docs.get(e.document_id)?.title ?? '', e.label), text: e.text };
        },
      });
    }
  }
  // A passage shown whole would print an analyst's e-mail address or telephone number word for word.
  const textOf = new Map(ev.map((e) => [e.id, e.text]));
  const contacts = withoutContactEmbeds(body, (id) => textOf.get(id));
  body = contacts.body;
  const lineGaps =
    topic.kind === 'section' || topic.kind === 'doc'
      ? findGaps(code.told(body), checkedSummary ?? '', ev.filter(ownLines))
      : [];

  if (!checkedSummary) checkedSummary = leadFromBody(body);
  // A lead that is a line of the body (the writer copied one, or the fallback above took one) is
  // written once more, for the page as a whole; and so is one of which nothing is left, over a page
  // that is a table and has no line to take. One that opens with an old reply is written again to say
  // first what the page is about. Never a lead a person wrote.
  let leadRepaired = false;
  const opens =
    checkedSummary && acrossDocuments(topic.kind)
      ? opensWithYear(checkedSummary, title, yearOfSentence(ev, docs))
      : undefined;
  if (!human?.summary && (!checkedSummary || opens || leadRepeatsBody(checkedSummary, body))) {
    const better = await repairLead(
      title,
      code.back(body),
      checkedSummary && opens ? { lead: checkedSummary, opens } : undefined,
      ev,
      docs,
      uncitedFigures,
      taskId,
    );
    // Held to what the lead it replaces was held to (gateClaims): an opinion or a forecast in it says who and when.
    if (better) for (const [k, x] of better.support) claimed.set(k, x);
    const gatedLead = better
      ? gateClaims({
          body: '',
          summary: better.lead,
          title,
          passages: gatePassages,
          attributions,
          about: facts,
          claimed,
          keep: () => false,
          keepSummary: false,
        })
      : null;
    if (gatedLead?.summary) {
      checkedSummary = gatedLead.summary;
      rekey(claimed, gatedLead.rekeyed);
      claimHeld.push(...gatedLead.held);
      leadRepaired = true;
    }
  }
  // Still the same words twice, and writing the lead again did not help: one copy goes
  // (compile/shape.ts, settleLeadRepeats). Neither on a lead nor on lines people wrote.
  let leadSettled: Omit<Settled, 'lead' | 'body'> | undefined;
  if (!human && !leadRepaired && checkedSummary && leadRepeatsBody(checkedSummary, body)) {
    const s = settleLeadRepeats(checkedSummary, body);
    checkedSummary = s.lead;
    body = s.body;
    leadSettled = { fromBody: s.fromBody, fromLead: s.fromLead, left: s.left };
  }
  if (!human && checkedSummary) checkedSummary = leadOnce(checkedSummary);
  // The opening right under the lead saying what the lead says, in other words and from the
  // same passages, is left to the lead: the reader would meet it twice in a row.
  let leftToLead = 0;
  if (!human && checkedSummary) {
    const left = leaveToLead(body, checkedSummary);
    body = left.body;
    leftToLead = left.removed;
  }
  // The same statement twice in the body: the later copy goes, its citations kept on the first (compile/shape.ts).
  let repeatedLines = 0;
  if (!human) {
    const once = withoutRepeatedLines(body);
    body = once.body;
    repeatedLines = once.removed;
  }

  // A table or a list the checks took away, and the line that leads to it left (compile/whole.ts). What is put in its
  // place is the passage's own words, and stands on them.
  const whole = withWhole(body, {
    textOf: (id) => (textOf.has(id) ? withoutContactLines(textOf.get(id)!) : undefined),
    shows: (id) => !hasContact(textOf.get(id) ?? ''),
    theirs: isHuman,
  });
  body = whole.body;
  standOn(whole.added);

  // One shown in place of a line that could not be proved goes when the page has come to say all of it since.
  const saidWhole = (id: string) => {
    const text = textOf.get(id);
    if (!text || isFigureText(text)) return false;
    const c = linesCarried(
      text,
      code
        .told(body)
        .split('\n')
        .filter((l) => citedIds(l).includes(id))
        .join('\n'),
    );
    return c.lines > 0 && c.missing.length === 0;
  };
  // A passage shown whole is shown once, on a line of its own; and an overview's passage standing for one of its
  // document's pages is not shown at all, whichever step put it there (the writer, a patch, a line held back).
  const placed =
    amended || topic.kind === 'changes'
      ? body.split('\n')
      : placeEmbeds(body.split('\n'), (id) => labelOf.get(id)).filter((l) => {
          const shown = EMBEDDED.exec(l)?.[1];
          return !shown || isHuman(l) || (!standsFor.has(shown) && (shownByWriter.has(shown) || !saidWhole(shown)));
        });
  body = tidy(showOnce(placed).join('\n'));
  // Whatever took lines out above, no heading is left standing over nothing.
  if (!human) body = withoutEmptyHeadings(body);
  // A line put in for what the page left out, alone under a paragraph, is one too.
  if (topic.kind !== 'changes' && !amended) body = withoutLoneItems(body, isHuman);
  // Whose a block of code is, is said by the line that leads to it.
  const led = code.led(body, isHuman);
  body = led.text;
  standOn(led.put);
  // A source that is not shown is not spoken of, whatever its passages say of themselves (compile/unnamed.ts).
  if ([...docs.values()].some((d) => d.kept)) {
    const said = await unspoken(
      [checkedSummary ?? '', body, meta.questions.join('\n')],
      { documents: [...docs.keys()], name: title },
      taskId,
      isHuman,
    );
    checkedSummary = said.texts[0] || checkedSummary;
    body = said.texts[1];
    meta.questions = said.texts[2].split('\n').filter(Boolean);
    rekey(claimed, said.reworded);
  }
  const remaining = units(body);
  if (!human && remaining.filter((u) => u.cites.length > 0).length < 1 && citedIds(body).length === 0)
    throw new Error('nothing verifiable left after checks');

  // Aliases are names the sources give the subject. Those a passage defines beside the page's
  // name, and on a concept page those the writer proposes, are kept with the passage that ties
  // them to the subject (compile/aliases.ts); other pages keep proposed names their sources use.
  const passages = ev.filter((e) => e.role !== 'old').map((e) => ({ id: e.id, text: `${e.label}\n${e.text}` }));
  const ownNames = [...new Set([title.split('/').pop() ?? title, topic.name, ...fixedAliases])];
  const proposed = meta.aliases.filter((a) => a.length <= 60);
  const sourced: SourcedName[] = [
    ...definedBeside(ownNames, passages),
    ...(topic.kind === 'concept' ? tiedNames(proposed, ownNames, passages) : []),
  ];
  const haystack = normName(ev.map((e) => `${e.label}\n${e.text}`).join('\n'));
  const loose = topic.kind === 'concept' ? [] : proposed.filter((a) => haystack.includes(normName(a)));
  const titleNorm = normName(title);
  // What the page sets out as one of several, a row of its own table, is a part or a kind of the subject, not a name of it.
  // (The page of a document keeps the identifiers its tables list: an edition's number names the document.)
  const parts = topic.kind === 'doc' ? new Set<string>() : rowLabels(body);
  const aliases = [
    ...new Map(
      [...fixedAliases, ...sourced.map((n) => n.name), ...loose].map((a) => [normName(a), a.trim()]),
    ).entries(),
  ]
    .filter(([n]) => n.length >= 2 && n !== titleNorm && !parts.has(n))
    .map(([, a]) => a)
    .slice(0, 12);
  const aliasSources = [
    ...new Map(
      sourced.filter((n) => aliases.some((a) => normName(a) === normName(n.name))).map((n) => [normName(n.name), n]),
    ).values(),
  ];

  // Say beside each line what changed it, and keep the record of earlier changes that still show.
  let amendments: Amendment[] = [];
  if (prior?.body && changes.length) {
    const marked = markAmendments(priorLines, body.split('\n'), changes, amended?.applied.hints ?? new Map());
    body = marked.lines.join('\n');
    const records = new Map(
      [...(prior.meta?.amendments ?? []), ...(amended?.applied.amendments ?? []), ...marked.amendments].map((a) => [
        a.id,
        a,
      ]),
    );
    body = body
      .split('\n')
      .filter((l) => !isTombstone(l) || markIds(l).every((id) => records.has(id)))
      .map((l) => l.replace(MARK, (m, _k: string, id: string) => (records.has(id) ? m : '')))
      .join('\n');
    const live = new Set(markIds(body));
    amendments = [...records.values()].filter((a) => live.has(a.id));
  } else if (prior?.body && (prior.meta?.amendments?.length ?? 0) > 0) {
    // Written anew with no change in the sources (a new model, new instructions, a second pass):
    // the trail of the last amendment moves to the new text.
    const records = new Map(prior.meta!.amendments!.map((a) => [a.id, a]));
    body = carryMarks(priorLines, withoutMarks(body.split('\n')), (id) => records.has(id)).join('\n');
    const live = new Set(markIds(body));
    amendments = [...records.values()].filter((a) => live.has(a.id));
  } else body = withoutMarks(body.split('\n')).join('\n');

  // People's lines: the record follows those that still stand. One whose source changed under it is kept and flagged.
  const stillHuman = standing({ human }, code.back(body));
  const changedFrom = new Map(changes.filter((c) => c.from && c.kind !== 'added').map((c) => [c.from!.id, c]));
  const nowStale: StaleLine[] = human
    ? priorLines.flatMap((l) => {
        const c = isHuman(l)
          ? citedIds(l)
              .map((id) => changedFrom.get(id))
              .find((x) => !!x)
          : undefined;
        return c
          ? [
              {
                h: lineKey(l),
                label: c.to?.label || c.from!.label,
                kind: c.kind === 'removed' ? ('removed' as const) : ('modified' as const),
                at: new Date().toISOString(),
              },
            ]
          : [];
      })
    : [];
  const humanStale = standingStale(
    [...new Map([...(prior?.meta?.human_stale ?? []), ...nowStale].map((x) => [x.h, x])).values()],
    stillHuman,
  );

  const byNorm = new Map(offered.map((l) => [normName(l.title), l]));
  const links = [...new Map(extractLinks(body).map((l) => [normName(l.target), l])).values()].map((l) => ({
    ...l,
    topicId: byNorm.get(normName(l.target))?.topicId,
  }));
  // The lead is part of the page: a passage it alone cites is covered (a sentence may have gone to it).
  const cited = new Set([...citedIds(code.told(body)), ...citedIds(checkedSummary)]);
  const required = [...groups.values()];
  return {
    title,
    summary: checkedSummary,
    body: code.back(body),
    aliases,
    ...(aliasSources.length ? { aliasSources } : {}),
    // On a page of changes the old wording is the subject; elsewhere an old clause is cited for an earlier value.
    earlier: topic.kind === 'changes' ? [] : ev.filter((e) => e.role === 'old' && cited.has(e.id)).map((e) => e.id),
    questions: meta.questions,
    categories: meta.categories,
    links,
    amendments,
    ev,
    ...(stillHuman ? { human: stillHuman } : {}),
    ...(humanStale.length ? { humanStale } : {}),
    support: finalSupport(checkedSummary ?? '', body, claimed),
    stats: {
      prompt_version: promptVersion(topic.kind),
      model: writerModel(),
      mode,
      ...(amended ? { amend: { version: AMEND_VERSION, changes: changes.length, ...amended.applied.stats } } : {}),
      amendments: amendments.length,
      evidence: ev.length,
      evidence_tokens: ev.reduce((n, e) => n + e.tokens, 0),
      units: remaining.length,
      cited_segments: cited.size,
      coverage: required.length
        ? Number((required.filter((g) => g.some((e) => cited.has(e.id))).length / required.length).toFixed(3))
        : 1,
      carried_sections: carried.size,
      ...(ev.some((e) => e.lists) ? { lists: ev.flatMap((e) => (e.lists ? [e.id] : [])) } : {}),
      // Of the lines of the passages this page owes, those it carries (a section's own, an overview's held).
      ...(topic.kind === 'section' || topic.kind === 'doc'
        ? { carried: carriedBy(code.told(body), checkedSummary ?? '', ev.filter(ownLines)) }
        : {}),
      patched,
      ...(patchRounds > 1 ? { patch_rounds: patchRounds } : {}),
      quoted,
      lead_repaired: leadRepaired,
      ...(leadSettled ? { lead_settled: leadSettled } : {}),
      ...(leftToLead ? { left_to_lead: leftToLead } : {}),
      ...(repeatedLines ? { repeated_lines: repeatedLines } : {}),
      // Headings as the writer and the checks left them, and those taken away for standing over one sentence.
      sections: drafted.sections,
      thin_sections: drafted.thin,
      ...(folded.folded.length ? { folded: folded.folded.slice(0, 20), folded_into: folded.into } : {}),
      // Source lines the article still does not reflect, by segment label.
      line_gaps: lineGaps
        .slice(0, 20)
        .map((g) => ({ label: g.ev.label, lines: g.lines.length, covered: Number(g.covered.toFixed(2)) })),
      verify: vstats,
      verify_notes: notes.slice(0, 40),
      claims: {
        ...gated.stats,
        ...(contacts.removed ? { embeds_removed: contacts.removed } : {}),
        ...(claimHeld.length ? { held_lines: claimHeld.slice(0, 30) } : {}),
      },
      dropped_uncited: uncited,
      dropped_numbers: badNumbers,
      dropped_off_picture: offPicture,
      ...(code.dropped() ? { dropped_code: code.dropped() } : {}),
      dropped_lines: droppedLines,
      ...(outdated.taken.length
        ? { outdated_restatements: outdated.taken.slice(0, 20).map((l) => l.slice(0, 200)) }
        : {}),
      ...(saidAgain.dropped.length ? { rows_said_again: saidAgain.dropped.length } : {}),
    },
  };
}
