import { useMemo } from 'react';
import type { DocumentView } from '../../api';
import { useRead } from '../../reads';

type Seg = DocumentView['segments'][number];
/** A passage as the read of one passage gives it (server/src/api/reader.ts). */
type Near = Pick<
  Seg,
  'id' | 'ordinal' | 'kind' | 'label' | 'path' | 'text' | 'page' | 'page_end' | 'page_label' | 'media'
>;
interface Around {
  version_id: string;
  passage: Near;
  before: Near[];
  after: Near[];
}

/**
 * The passage a source was opened at (#seg_…), when it did not come with the source: one run of a register's
 * thousands of rows, which are not all sent, or a passage whose file was read again since the link was made. The first
 * is fetched with the runs beside it and put in its place among the rest; of the second, the place it went to is the
 * one opened.
 */
export function useAsked(
  doc: DocumentView | undefined,
  target: string,
): { doc: DocumentView | undefined; target: string } {
  const missing = !!doc && target.startsWith('seg_') && !doc.segments.some((s) => s.id === target);
  const { data } = useRead<Around>(
    missing
      ? `/api/segments/${encodeURIComponent(target)}/context?before=2&after=2&version=${encodeURIComponent(doc.shown_version_id ?? '')}`
      : null,
  );
  return useMemo(() => {
    if (!doc || !missing || !data || data.version_id !== doc.shown_version_id) return { doc, target };
    const here = new Set(doc.segments.map((s) => s.id));
    const more = [...data.before, data.passage, ...data.after]
      .filter((p) => !here.has(p.id))
      .map((p): Seg => ({ ...p, change: 'same', material: false, quality: [], articles: [] }));
    if (more.length === 0) return { doc, target: data.passage.id };
    return {
      doc: { ...doc, segments: [...doc.segments, ...more].sort((a, b) => a.ordinal - b.ordinal) },
      target: data.passage.id,
    };
  }, [doc, target, missing, data]);
}
