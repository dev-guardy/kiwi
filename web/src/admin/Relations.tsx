/**
 * Relations between sources that rules or a model could not settle, for a person to decide
 * (GET /api/admin/sources/relations?status=uncertain, server/src/api/sources-admin.ts). Only
 * relations whose two sources this administrator may read are listed; the overview counts the
 * others without naming them. The controls are the source page's own (RelationDecide).
 *
 * A model's reasoning calls the two sources A and B, A being the one whose edition has the
 * smaller id (server ingest/relate.ts, shownAs): the row marks them so, and says the names of
 * relations it uses ("same_subject") in words.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { RelationKind, RelationStatus, SourceRelation } from '../api';
import { Time } from '../components/ui';
import { inEveryLocale, Rich, useEveryLocale, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { RelationDecide } from '../pages/source/actions';
import { relationKey, ruleName } from '../pages/source/words';
import { Empty, LoadError, SectionHead, SkeletonRows, Updated, useLoad, useNotify } from './ui';
// The decision controls are styled with the source page's (rel-actions).
import '../sources.css';

/** A relation as the queue gives it (server/src/ingest/relations.ts, Relation). */
interface QueuedRelation {
  id: string;
  kind: RelationKind;
  status: RelationStatus;
  from: { document_id: string; title: string; version_id?: string | null };
  to: { document_id: string; title: string; version_id?: string | null };
  directed: boolean;
  confidence: number | null;
  decided_by: 'rule' | 'model' | 'person';
  note: string;
  evidence: { rule?: string; verdict?: { reasons?: string; model?: string | null } };
  updated_at: string;
}

const LIMIT = 100;
/** The names of relations a model may write in its reasoning. */
const KINDS = [
  'revision_of',
  'series_next',
  'same_subject',
  'corrects',
  'retracts',
  'supersedes',
  'translation_of',
  'duplicate',
] as const;

/** The queue item as the source page's controls take it: said of its `from` source. */
const asSourceRelation = (r: QueuedRelation): SourceRelation => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  side: r.directed ? 'from' : null,
  other: { document_id: r.to.document_id, title: r.to.title },
  confidence: r.confidence,
  decided_by: r.decided_by,
  decided_at: r.updated_at,
  note: r.note,
  reasons: r.evidence.verdict?.reasons ?? null,
  rule: r.evidence.rule ?? null,
});

/** The model's names of relations in a reasoning, in words of the reasoning's own language. */
function plainKinds(text: string): string {
  const ko = /[가-힣]/.test(text) ? 1 : 0;
  return text.replace(/(?<![A-Za-z_])([a-z]+_[a-z_]+|duplicate|none)(?![A-Za-z_])/g, (code) => {
    if (code === 'none') return inEveryLocale('admin.rel.kind.none')[ko] ?? code;
    return (KINDS as readonly string[]).includes(code) ? (inEveryLocale(`relkind.${code}` as Key)[ko] ?? code) : code;
  });
}

/** Which of the two sources the reasoning calls A, when it speaks of A and B and the editions are known. */
function sideA(r: QueuedRelation, why: string): 'from' | 'to' | null {
  if (!/(?<![A-Za-z])[AB](?![A-Za-z])/.test(why) || !r.from.version_id || !r.to.version_id) return null;
  return r.from.version_id <= r.to.version_id ? 'from' : 'to';
}

function RelationRow({ r, onDecided }: { r: QueuedRelation; onDecided: () => void }) {
  const t = useT();
  const [whole, setWhole] = useState(false);
  const s = asSourceRelation(r);
  const rule = ruleName(t, s.rule);
  const why = plainKinds([rule, s.reasons, s.note].filter(Boolean).join(' · '));
  const a = sideA(r, why);
  const mark = (side: 'from' | 'to') =>
    a && (
      <span className="adm-ab" title={t('admin.rel.ab', { letter: a === side ? 'A' : 'B' })}>
        {a === side ? 'A' : 'B'}
      </span>
    );
  return (
    <li className="adm-rel">
      <ul className="adm-rel-docs">
        <li>
          {mark('from')}
          <Link to={`/d/${r.from.document_id}`}>{r.from.title}</Link>
        </li>
        <li>
          {mark('to')}
          <span className="adm-rel-sentence">
            <Rich
              text={t(relationKey(s))}
              vars={{ title: r.to.title }}
              parts={{ a: (x) => <Link to={`/d/${r.to.document_id}`}>{x}</Link> }}
            />
          </span>
        </li>
      </ul>
      <p className="adm-rel-meta">
        <span>{t(`doc.relations.by.${r.decided_by}` as Key)}</span>
        {r.confidence !== null && <span>{t('doc.relations.confidence', { n: Math.round(r.confidence * 100) })}</span>}
        <Time iso={r.updated_at} />
      </p>
      {why && (
        <div>
          <p className={`adm-rel-why${whole ? '' : ' clamped'}`}>{why}</p>
          {why.length > 140 && (
            <button type="button" className="adm-toggle-more" aria-expanded={whole} onClick={() => setWhole((w) => !w)}>
              {t(whole ? 'admin.ai.editorial.less' : 'admin.rel.whole')}
            </button>
          )}
        </div>
      )}
      <RelationDecide docId={r.from.document_id} r={s} onDecided={onDecided} />
    </li>
  );
}

export function RelationsTab() {
  const t = useT();
  // A reasoning's relation names are put in the words of the reasoning's own language (plainKinds).
  useEveryLocale();
  const notify = useNotify();
  const { data, error, stale, reload } = useLoad<{ relations: QueuedRelation[] }>(
    `/api/admin/sources/relations?status=uncertain&limit=${LIMIT}`,
  );
  const list = data?.relations ?? [];
  const decided = () => {
    notify(t('doc.relations.saved'));
    void reload();
  };

  return (
    <section aria-labelledby="adm-rel-title">
      <SectionHead
        id="adm-rel-title"
        title={t('admin.rel.title')}
        count={data ? list.length : null}
        sub={t('admin.rel.sub')}
        actions={data ? <Updated at={null} busy={stale} onRefresh={reload} /> : undefined}
      />
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <SkeletonRows rows={4} lead={false} />
      ) : list.length === 0 ? (
        <Empty title={t('admin.rel.none')} />
      ) : (
        <ul className={`adm-rel-list${stale ? ' adm-stale' : ''}`} aria-busy={stale}>
          {list.map((r) => (
            <RelationRow key={r.id} r={r} onDecided={decided} />
          ))}
        </ul>
      )}
      {data && list.length >= LIMIT && <p className="adm-hint">{t('admin.rel.shown', { n: LIMIT })}</p>}
      <p className="adm-hint">{t('admin.rel.hint')}</p>
    </section>
  );
}
