/**
 * What the agents read out of the sources at a place: the pictures (charts, diagrams, photos, each read by
 * the vision model) and the tables, gathered by folder. Each leads to its place in its source. The same
 * material the writers find by meaning, here to be browsed the way the folders are kept.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../../api';
import { Empty, SkeletonRows } from '../../components/ui';
import { useT } from '../../i18n';
import { useRead } from '../../reads';
import { at } from '../../space';
import type { DriveCollection } from './model';

interface Figure {
  segment_id: string;
  document_id: string;
  source: string;
  label: string;
  caption: string;
  width: number | null;
  height: number | null;
}
interface Table {
  segment_id: string;
  document_id: string;
  source: string;
  label: string;
  rows: string[][];
}
interface Extracts<T> {
  kind: 'figure' | 'table';
  total: number;
  items: T[];
}

const PAGE = 24;

export function ExtractsView({
  col,
  folder,
  view,
}: {
  col: DriveCollection;
  folder: string | null;
  view: 'figures' | 'tables';
}) {
  const t = useT();
  const kind = view === 'figures' ? 'figure' : 'table';
  const path = `/api/drive/${encodeURIComponent(col.id)}/extracts?kind=${kind}&limit=${PAGE}${folder ? `&folder=${encodeURIComponent(folder)}` : ''}`;
  const first = useRead<Extracts<Figure | Table>>(path, { keep: true });
  const [more, setMore] = useState<Array<Figure | Table>>([]);
  const [busy, setBusy] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what was loaded beyond the first page belongs to the place it was loaded at
  useEffect(() => setMore([]), [path]);
  if (!first.data) return first.error ? <Empty title={t('drive.failed')} alert /> : <SkeletonRows rows={4} lead />;
  const items = [...first.data.items, ...more];
  const total = first.data.total;
  const loadMore = async () => {
    setBusy(true);
    try {
      const next = await get<Extracts<Figure | Table>>(`${path}&offset=${items.length}`);
      setMore((m) => [...m, ...next.items]);
    } finally {
      setBusy(false);
    }
  };
  if (items.length === 0)
    return (
      <Empty title={t(kind === 'figure' ? 'drive.data.noFigures' : 'drive.data.noTables')}>
        {t('drive.data.hint')}
      </Empty>
    );
  return (
    <div className="drive-extracts" data-kind={kind}>
      <p className="drive-hint" aria-live="polite">
        {t.n(kind === 'figure' ? 'drive.data.figuresCount' : 'drive.data.tablesCount', total)}
      </p>
      {kind === 'figure' ? (
        <ul className="drive-figures">
          {(items as Figure[]).map((f) => (
            <li key={f.segment_id}>
              <Link to={`/d/${f.document_id}#${f.segment_id}`}>
                <span className="drive-figure-frame">
                  <img
                    src={at(`/api/media/${f.segment_id}?w=320`)}
                    alt={f.caption || f.label}
                    loading="lazy"
                    decoding="async"
                    width={f.width ?? undefined}
                    height={f.height ?? undefined}
                  />
                </span>
                <span className="drive-figure-caption">{f.caption || f.label}</span>
                <span className="meta">
                  {f.source} · {f.label}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="drive-tables">
          {(items as Table[]).map((x) => (
            <li key={x.segment_id}>
              <Link to={`/d/${x.document_id}#${x.segment_id}`}>
                <span className="drive-table-frame">
                  <table>
                    <tbody>
                      {x.rows.map((r, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one table's preview, in order
                        <tr key={i}>
                          {r.map((cell, j) =>
                            i === 0 ? (
                              // biome-ignore lint/suspicious/noArrayIndexKey: the cells of one row, in order
                              <th key={j}>{cell}</th>
                            ) : (
                              // biome-ignore lint/suspicious/noArrayIndexKey: the cells of one row, in order
                              <td key={j}>{cell}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </span>
                <span className="meta">
                  {x.source} · {x.label}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items.length < total && (
        <button type="button" className="btn small" disabled={busy} onClick={() => void loadMore()}>
          {t('drive.data.more')}
        </button>
      )}
    </div>
  );
}
