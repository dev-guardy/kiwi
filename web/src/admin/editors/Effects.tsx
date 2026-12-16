/**
 * "What this profile changes": the parameters the server computes from a profile (agents/params.ts),
 * said in words. Only what differs from the wiki without profiles is listed, so a profile with
 * middle leanings says it changes nothing, which is what the code does with it.
 */
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import type { Fields, Effects as Fx } from './types';

type T = ReturnType<typeof useT>;

function discoveryLine(t: T, fx: Fx['discovery']): string | null {
  const parts: string[] = [];
  const p = fx.params;
  if (p.breadth !== undefined) parts.push(t('agents.fx.discovery.breadth', { n: fmtNum(p.breadth, 1) }));
  if (p.closeness !== undefined) parts.push(t('agents.fx.discovery.closeness', { n: fmtNum(p.closeness, 2) }));
  if (p.unfamiliar !== undefined) parts.push(t('agents.fx.discovery.unfamiliar', { n: p.unfamiliar }));
  if (p.assertiveness !== undefined)
    parts.push(t('agents.fx.discovery.assertiveness', { n: fmtNum(p.assertiveness, 2) }));
  // An overlap of 1 can never be reached: a new topic is never folded into a page.
  if (p.extendOverlap !== undefined)
    parts.push(
      p.extendOverlap >= 1
        ? t('agents.fx.discovery.extendNever')
        : t('agents.fx.discovery.extendOverlap', { n: fmtNum(p.extendOverlap, 2) }),
    );
  if (fx.starts)
    parts.push(
      t('agents.fx.discovery.starts', { list: fx.starts.map((s) => t(`agents.start.${s}` as Key)).join(', ') }),
    );
  return parts.length ? t('agents.fx.discovery', { list: parts.join(', ') }) : null;
}

/** The lines, in the order work is chosen and done: what it takes first, how it looks, reviews, writes, organises. */
export function effectLines(
  t: T,
  fx: Fx,
  f: Pick<Fields, 'roles' | 'dispositions' | 'tools' | 'model' | 'limits'>,
): string[] {
  const out: string[] = [];
  if (fx.prefers.length)
    out.push(t('agents.fx.prefers', { list: fx.prefers.map((w) => t(`agents.fx.window.${w}` as Key)).join(', ') }));
  if (f.roles.includes('discover')) {
    const d = discoveryLine(t, fx.discovery);
    if (d) out.push(d);
  }
  if (f.roles.includes('review')) {
    if (f.dispositions.counter !== 'medium')
      out.push(
        fx.review.searchesPerClaim > 0
          ? t.n('agents.fx.review', fx.review.searchesPerClaim, {
              claims: fx.review.claims,
              searched: fx.review.searchedClaims,
            })
          : t('agents.fx.review.none', { claims: fx.review.claims }),
      );
    if (fx.review.holdOnMinor) out.push(t('agents.fx.review.holds'));
    if (f.model) out.push(t('agents.fx.model', { model: f.model }));
  }
  if (f.roles.includes('write') && fx.style) {
    const parts = [
      ...(fx.style.reader !== 'general' ? [t(`agents.fx.style.reader.${fx.style.reader}` as Key)] : []),
      ...(fx.style.length !== 'standard' ? [t(`agents.fx.style.length.${fx.style.length}` as Key)] : []),
    ];
    if (parts.length) out.push(t('agents.fx.style', { list: parts.join(', ') }));
    if (fx.style.note) out.push(t('agents.fx.style.note'));
  }
  if (f.roles.includes('organise') && f.dispositions.merge !== 'balanced')
    out.push(
      t('agents.fx.organise', {
        near: Math.round(fx.organise.nameNear * 100),
        min: fx.organise.sharedMin,
        share: Math.round(fx.organise.sharedShare * 100),
      }),
    );
  if (f.roles.includes('organise') && f.tools.merge === 'apply') out.push(t('agents.fx.mergeApply'));
  if (f.tools.publish === 'propose') out.push(t('agents.fx.publish'));
  if (f.limits.concurrent > 0) out.push(t.n('agents.fx.limit', f.limits.concurrent));
  return out;
}

/** The label of a choice: the middle one is "usual" for every leaning. */
export function choiceLabel(d: string, value: string): Key {
  const usual = value === 'medium' || value === 'balanced' || value === 'general' || value === 'standard';
  return usual ? 'agents.form.usual' : (`agents.d.${d}.${value}` as Key);
}

export function EffectsPanel({
  lines,
  basis,
  error,
}: {
  lines: string[] | null;
  basis: 'saved' | 'draft';
  error?: string;
}) {
  const t = useT();
  return (
    <aside className="agt-fx" aria-labelledby="agt-fx-title" aria-live="polite">
      <h4 id="agt-fx-title">{t('agents.form.changes')}</h4>
      {error ? (
        <p className="agt-fx-note">{t('agents.fx.failed', { error })}</p>
      ) : lines === null ? (
        <p className="agt-fx-note">
          <span className="skeleton agt-wait" />
        </p>
      ) : lines.length === 0 ? (
        <p>{t('agents.form.changes.none')}</p>
      ) : (
        <ul>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      <p className="agt-fx-note">{t(basis === 'saved' ? 'agents.fx.saved' : 'agents.fx.draft')}</p>
    </aside>
  );
}
