/**
 * Putting an edit together with what the page became meanwhile: what the edit changed (base → mine),
 * what the page changed (base → now), and the merged text, where each place both changed is marked
 * and settled by a person. Nothing typed is lost: until every such place is settled the merge is not
 * applied, and cancelling leaves the edit as it was.
 */
import { diffLines } from 'diff';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import { type Block, type Choice, conflicts, merge1, merge3, resolve } from '../merge3';
import { Sliding } from '../motion';
import { Alert } from './icons';
import { Badge } from './ui';
import '../editing.css';

export interface Text {
  summary: string;
  body: string;
}

/** A stretch of unchanged lines: its ends, with the middle folded. */
function Same({ lines }: { lines: string[] }) {
  const t = useT();
  if (lines.length <= 4)
    return (
      <div className="mg-same">
        {lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one unchanged stretch, in order, fixed for the merge on screen
          <p key={i}>{l || ' '}</p>
        ))}
      </div>
    );
  return (
    <div className="mg-same">
      <p>{lines[0] || ' '}</p>
      <p className="mg-fold">{t('merge.folded', { n: lines.length - 2 })}</p>
      <p>{lines.at(-1) || ' '}</p>
    </div>
  );
}

/** Lines as they are; a blank one is said to be blank, so that it is not an empty stripe. */
function Lines({ lines, kind }: { lines: string[]; kind: 'add' | 'del' | 'plain' }) {
  const t = useT();
  if (lines.length === 0) return kind === 'del' ? null : <p className="mg-empty">{t('merge.nothing')}</p>;
  return (
    <>
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one side of a conflict, in order, fixed for the merge on screen
        <p key={i} className={`mg-line ${kind}`}>
          {l.trim() ? l : <span className="mg-blank">{t('merge.blank')}</span>}
        </p>
      ))}
    </>
  );
}

/** One side's change as a line diff, with unchanged stretches folded. */
function LineDiff({ before, after }: { before: string; after: string }) {
  const t = useT();
  const parts = useMemo(() => diffLines(`${before}\n`, `${after}\n`), [before, after]);
  if (before === after) return <p className="mg-empty">{t('merge.noChange')}</p>;
  return (
    <div className="diff-doc mg-diff">
      {parts.map((p, i) =>
        p.added || p.removed ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line comparison, in order; they hold no state
          <div key={i} className={`diff-line ${p.added ? 'add' : 'del'}`}>
            <span className="sr-only">{t(p.added ? 'merge.added' : 'merge.removed')}</span>
            {p.value.replace(/\n$/, '')}
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line comparison, in order; they hold no state
          <div key={i} className="diff-line same">
            {p.value.length > 240
              ? `${p.value.slice(0, 100).trimEnd()}\n  ⋯\n${p.value.slice(-100).trimStart()}`
              : p.value.replace(/\n$/, '')}
          </div>
        ),
      )}
    </div>
  );
}

const CHOICES: Array<
  ['mine' | 'theirs' | 'both' | 'write', 'merge.takeMine' | 'merge.takeTheirs' | 'merge.takeBoth' | 'merge.write']
> = [
  ['mine', 'merge.takeMine'],
  ['theirs', 'merge.takeTheirs'],
  ['both', 'merge.takeBoth'],
  ['write', 'merge.write'],
];

/** A place both sides changed: the two versions, and the person's pick. */
function Conflict({
  b,
  n,
  of,
  labels,
  choice,
  onChoose,
}: {
  b: Extract<Block, { kind: 'conflict' }>;
  n: number;
  of: number;
  labels: { base: string; mine: string; theirs: string };
  choice: Choice | undefined;
  onChoose: (c: Choice) => void;
}) {
  const t = useT();
  const [showBase, setShowBase] = useState(false);
  const id = useId();
  const picked = typeof choice === 'object' ? 'write' : choice;
  return (
    <section className={`mg-block mg-conflict${choice ? ' settled' : ''}`} aria-labelledby={`${id}-h`}>
      <header>
        <h4 id={`${id}-h`}>
          <Alert size={14} aria-hidden /> {t('merge.conflict', { n, of })}
        </h4>
        {choice ? <Badge tone="ok">{t('merge.settled')}</Badge> : <Badge tone="warn">{t('merge.open')}</Badge>}
      </header>
      <div className="mg-sides">
        <div className="mg-side mine">
          <span className="mg-side-label">{labels.mine}</span>
          <Lines lines={b.mine} kind="plain" />
        </div>
        <div className="mg-side theirs">
          <span className="mg-side-label">{labels.theirs}</span>
          <Lines lines={b.theirs} kind="plain" />
        </div>
      </div>
      <button type="button" className="mg-link" aria-expanded={showBase} onClick={() => setShowBase(!showBase)}>
        {t('merge.showBase', { base: labels.base })}
      </button>
      {showBase && (
        <div className="mg-side base">
          <span className="mg-side-label">{labels.base}</span>
          <Lines lines={b.base} kind="plain" />
        </div>
      )}
      <Sliding className="segmented mg-choices" role="group" aria-label={t('merge.choose', { n })}>
        {CHOICES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={picked === value}
            onClick={() =>
              onChoose(
                value === 'write' ? { text: typeof choice === 'object' ? choice.text : b.mine.join('\n') } : value,
              )
            }
          >
            {t(label, { mine: labels.mine, theirs: labels.theirs })}
          </button>
        ))}
      </Sliding>
      {choice && typeof choice !== 'object' && (
        <div className="mg-side result">
          <span className="mg-side-label">{t('merge.result')}</span>
          <Lines lines={resolve([b], new Map([[0, choice]])).lines} kind="plain" />
        </div>
      )}
      {typeof choice === 'object' && (
        <label className="mg-write">
          <span className="sr-only">{t('merge.write')}</span>
          <textarea
            value={choice.text}
            rows={Math.min(12, Math.max(3, choice.text.split('\n').length + 1))}
            onChange={(e) => onChoose({ text: e.target.value })}
            spellCheck={false}
          />
        </label>
      )}
    </section>
  );
}

/** Lines one side changed and the other did not, taken as they are. */
function Taken({
  b,
  labels,
}: {
  b: Extract<Block, { kind: 'mine' | 'theirs' | 'both' }>;
  labels: { mine: string; theirs: string };
}) {
  const t = useT();
  return (
    <div className={`mg-block mg-taken ${b.kind}`}>
      <span className="mg-origin">
        {b.kind === 'both'
          ? t('merge.fromBoth')
          : t('merge.from', { who: b.kind === 'mine' ? labels.mine : labels.theirs })}
      </span>
      <Lines lines={b.base} kind="del" />
      <Lines lines={b.lines} kind="add" />
    </div>
  );
}

export function MergeView({
  labels,
  base,
  mine,
  theirs,
  onApply,
  onCancel,
}: {
  labels: { base: string; mine: string; theirs: string };
  base: Text;
  mine: Text;
  theirs: Text;
  onApply: (merged: Text) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<'merged' | 'mine' | 'theirs'>('merged');
  const lead = useMemo(
    () => merge1(base.summary, mine.summary, theirs.summary),
    [base.summary, mine.summary, theirs.summary],
  );
  const blocks = useMemo(
    () => merge3(base.body.split('\n'), mine.body.split('\n'), theirs.body.split('\n')),
    [base.body, mine.body, theirs.body],
  );
  const [choices, setChoices] = useState<Map<string, Choice>>(new Map());
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => heading.current?.focus(), []);

  const total = conflicts(blocks) + (lead.kind === 'conflict' ? 1 : 0);
  const bodyChoices = useMemo(
    () => new Map([...choices].filter(([k]) => k !== 'lead').map(([k, v]) => [Number(k), v])),
    [choices],
  );
  const merged = resolve(blocks, bodyChoices);
  const leadOut = resolve([lead], new Map(choices.has('lead') ? [[0, choices.get('lead')!]] : []));
  const open = merged.open + leadOut.open;
  const choose = (key: string) => (c: Choice) => setChoices((m) => new Map(m).set(key, c));
  let n = 0;

  return (
    <section className="merge" aria-labelledby={titleId}>
      <header className="merge-head">
        <h2 id={titleId} ref={heading} tabIndex={-1}>
          {t('merge.title')}
        </h2>
        <p>{t('merge.intro', labels)}</p>
        <Sliding className="tabs" role="tablist" aria-label={t('merge.views')}>
          {(['merged', 'mine', 'theirs'] as const).map((v) => (
            <button
              key={v}
              role="tab"
              type="button"
              aria-selected={tab === v}
              className={tab === v ? 'active' : ''}
              onClick={() => setTab(v)}
            >
              {v === 'merged'
                ? t('merge.tabMerged')
                : t('merge.tabChange', { from: labels.base, to: v === 'mine' ? labels.mine : labels.theirs })}
            </button>
          ))}
        </Sliding>
      </header>

      <div
        className="merge-body"
        role="tabpanel"
        aria-label={
          tab === 'merged'
            ? t('merge.tabMerged')
            : t('merge.tabChange', { from: labels.base, to: tab === 'mine' ? labels.mine : labels.theirs })
        }
      >
        {tab === 'merged' ? (
          <>
            <h3 className="mg-part">{t('edit.lead')}</h3>
            {lead.kind === 'same' ? (
              <Same lines={lead.lines} />
            ) : lead.kind === 'conflict' ? (
              <Conflict
                b={lead}
                n={++n}
                of={total}
                labels={labels}
                choice={choices.get('lead')}
                onChoose={choose('lead')}
              />
            ) : (
              <Taken b={lead} labels={labels} />
            )}
            <h3 className="mg-part">{t('edit.body')}</h3>
            {blocks.map((b, i) =>
              b.kind === 'same' ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: a block is known by its place in the merge: the choices are kept by that index (merge3.ts resolve), and the three texts do not change while the merge is open
                <Same key={i} lines={b.lines} />
              ) : b.kind === 'conflict' ? (
                <Conflict
                  // biome-ignore lint/suspicious/noArrayIndexKey: a block is known by its place in the merge: the choices are kept by that index (merge3.ts resolve), and the three texts do not change while the merge is open
                  key={i}
                  b={b}
                  n={++n}
                  of={total}
                  labels={labels}
                  choice={choices.get(String(i))}
                  onChoose={choose(String(i))}
                />
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: a block is known by its place in the merge: the choices are kept by that index (merge3.ts resolve), and the three texts do not change while the merge is open
                <Taken key={i} b={b} labels={labels} />
              ),
            )}
          </>
        ) : (
          <>
            <h3 className="mg-part">{t('edit.lead')}</h3>
            <LineDiff before={base.summary} after={tab === 'mine' ? mine.summary : theirs.summary} />
            <h3 className="mg-part">{t('edit.body')}</h3>
            <LineDiff before={base.body} after={tab === 'mine' ? mine.body : theirs.body} />
          </>
        )}
      </div>

      <footer className="merge-foot">
        <p className={`merge-status${open ? ' warn' : ''}`} role="status">
          {total === 0 ? t('merge.clean') : open ? t.n('merge.left', open) : t('merge.allSettled')}
        </p>
        <div className="actions">
          <button type="button" className="btn" onClick={onCancel}>
            {t('edit.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={open > 0}
            onClick={() => onApply({ summary: leadOut.lines.join(' ').trim(), body: merged.lines.join('\n') })}
          >
            {t('merge.apply')}
          </button>
        </div>
      </footer>
    </section>
  );
}
