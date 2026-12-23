/**
 * Relations between sources that rules or a model could not settle, for a person to decide
 * (GET /api/admin/sources/relations?status=uncertain, server/src/api/sources-admin.ts). Only
 * relations whose two sources this administrator may read are listed; the overview counts the
 * others without naming them. The controls are the source page's own (RelationDecide).
 *
 * Under them, what the wiki's sources cite and the wiki does not hold, the most widely cited first
 * (GET /api/admin/sources/wanted): the originals worth adding next. Then the citations of articles
 * that are not there now, the articles whose table was not read, and the appendices the wiki has
 * only the titles of, which come in files of their own.
 *
 * A model's reasoning calls the two sources A and B, A being the one whose edition has the
 * smaller id (server ingest/relate.ts, shownAs): the row marks them so, and says the names of
 * relations it uses ("same_subject") in words.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { CitedSource, Misfit, RelationKind, RelationStatus, SourceRelation } from '../api';
import { MisfitNow, nameOf, placeAt } from '../components/PlaceLinks';
import { Time } from '../components/ui';
import { inEveryLocale, type Key, Rich, useEveryLocale, useT } from '../i18n';
import { RelationDecide } from '../pages/source/actions';
import { relationKey, ruleName } from '../pages/source/words';
import { fmtNum } from '../util';
import { Empty, LoadError, SectionHead, SkeletonRows, TableFrame, Updated, useLoad, useNotify } from './ui';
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
  // A reasoning's relation names are put in the words of the reasoning's own language (plainKinds).
  useEveryLocale();
  return (
    <>
      <Uncertain />
      <Wanted />
    </>
  );
}

/** A source that is cited and not held (server/src/search/linked.ts, Wanted). */
interface WantedSource {
  name: string;
  passages: number;
  places: number;
  by: CitedSource[];
}
/** A source whose file has only the titles of some appendices (server/src/search/linked.ts, Untold). */
interface UntoldSource {
  document_id: string;
  title: string;
  annexes: Array<{ segment_id: string; label: string }>;
}
/** Rows shown before the rest are asked for, and sources named in a row. */
const WANTED_FIRST = 8;
const WANTED_BY = 2;

function Wanted() {
  const t = useT();
  const { data, error, reload } = useLoad<{
    sources: WantedSource[];
    annexes: UntoldSource[];
    misfits: Misfit[];
    holes: UntoldSource[];
  }>('/api/admin/sources/wanted');
  const [all, setAll] = useState(false);
  const list = data?.sources ?? [];
  const untold = data && (
    <>
      {data.misfits.length > 0 && <Misfits list={data.misfits} />}
      {data.holes.length > 0 && <Untold list={data.holes} what="holes" />}
      {data.annexes.length > 0 && <Untold list={data.annexes} what="untold" />}
    </>
  );
  if (data && list.length === 0) return untold;
  return (
    <>
      <section className="adm-section" aria-labelledby="adm-wanted-title">
        <div className="adm-section-head">
          <h2 id="adm-wanted-title">
            {t('admin.wanted.title')}
            {data && <span className="adm-head-n">{fmtNum(list.length)}</span>}
          </h2>
        </div>
        <p className="adm-hint">{t('admin.wanted.sub')}</p>
        {error && !data ? (
          <LoadError text={error} onRetry={() => void reload()} />
        ) : !data ? (
          <SkeletonRows rows={WANTED_FIRST} lead={false} />
        ) : (
          <>
            <TableFrame label={t('admin.wanted.title')}>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">{t('admin.wanted.col.name')}</th>
                    <th scope="col" className="num">
                      {t('admin.wanted.col.sources')}
                    </th>
                    <th scope="col" className="num">
                      {t('admin.wanted.col.passages')}
                    </th>
                    <th scope="col">{t('admin.wanted.col.by')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(all ? list : list.slice(0, WANTED_FIRST)).map((w) => (
                    <tr key={w.name}>
                      <th scope="row" className="name">
                        {w.name}
                      </th>
                      <td className="num strong">{fmtNum(w.by.length)}</td>
                      <td className="num">{fmtNum(w.passages)}</td>
                      <td className="adm-wanted-by">
                        {w.by.slice(0, WANTED_BY).map((s) => (
                          <span key={s.document_id}>
                            <Link to={`/d/${s.document_id}`}>{s.title}</Link>
                          </span>
                        ))}
                        {w.by.length > WANTED_BY && (
                          <span>{t('search.more.rest', { n: fmtNum(w.by.length - WANTED_BY) })}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
            {list.length > WANTED_FIRST && (
              <button type="button" className="adm-toggle-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
                {all ? t('admin.ai.editorial.less') : t('admin.wanted.all', { n: fmtNum(list.length) })}
              </button>
            )}
          </>
        )}
      </section>
      {untold}
    </>
  );
}

function Misfits({ list }: { list: Misfit[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  return (
    <section className="adm-section" aria-labelledby="adm-misfits-title">
      <div className="adm-section-head">
        <h2 id="adm-misfits-title">
          {t('admin.misfits.title')}
          <span className="adm-head-n">{fmtNum(list.length)}</span>
        </h2>
      </div>
      <p className="adm-hint">{t('admin.misfits.sub')}</p>
      <TableFrame label={t('admin.misfits.title')}>
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">{t('admin.misfits.col.at')}</th>
              <th scope="col">{t('admin.misfits.col.said')}</th>
              <th scope="col">{t('admin.misfits.col.now')}</th>
            </tr>
          </thead>
          <tbody>
            {(all ? list : list.slice(0, WANTED_FIRST)).map((m) => (
              <tr key={`${m.segment_id} ${m.said}`}>
                <th scope="row" className="name">
                  <Link to={placeAt(m.document_id, m.segment_id)}>
                    {m.title} {nameOf(m.label)}
                  </Link>
                </th>
                <td>{m.said}</td>
                <td>
                  <MisfitNow misfit={m} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
      {list.length > WANTED_FIRST && (
        <button type="button" className="adm-toggle-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? t('admin.ai.editorial.less') : t('admin.wanted.all', { n: fmtNum(list.length) })}
        </button>
      )}
    </section>
  );
}

const WORDS_OF = {
  untold: { title: 'admin.untold.title', sub: 'admin.untold.sub', col: 'admin.untold.col.annexes' },
  holes: { title: 'admin.holes.title', sub: 'admin.holes.sub', col: 'admin.holes.col.articles' },
} as const;

function Untold({ list, what }: { list: UntoldSource[]; what: keyof typeof WORDS_OF }) {
  const t = useT();
  const words = WORDS_OF[what];
  return (
    <section className="adm-section" aria-labelledby={`adm-${what}-title`}>
      <div className="adm-section-head">
        <h2 id={`adm-${what}-title`}>
          {t(words.title)}
          <span className="adm-head-n">{fmtNum(list.reduce((n, s) => n + s.annexes.length, 0))}</span>
        </h2>
      </div>
      <p className="adm-hint">{t(words.sub)}</p>
      <TableFrame label={t(words.title)}>
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">{t('admin.untold.col.source')}</th>
              <th scope="col">{t(words.col)}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.document_id}>
                <th scope="row" className="name">
                  <Link to={`/d/${s.document_id}`}>{s.title}</Link>
                </th>
                <td className="adm-untold">
                  {s.annexes.map((a) => (
                    <Link key={a.segment_id} to={`/d/${s.document_id}#${a.segment_id}`}>
                      {a.label}
                    </Link>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </section>
  );
}

function Uncertain() {
  const t = useT();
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
