import { useT } from '../i18n';
import { Chevron } from './icons';

/**
 * Which page numbers to offer: the first, the last, and the ones around the page being read,
 * with a gap (null) where numbers are left out. At most seven numbers, so the row is as
 * wide on page 90 of 200 as on page 2 of 3.
 */
export function pageNumbers(page: number, pages: number): Array<number | null> {
  const AROUND = 2;
  const from = Math.max(2, Math.min(page - AROUND, pages - 2 * AROUND - 1));
  const to = Math.min(pages - 1, Math.max(page + AROUND, 2 * AROUND + 2));
  const out: Array<number | null> = [1];
  if (from > 2) out.push(null);
  for (let n = from; n <= to; n++) out.push(n);
  if (to < pages - 1) out.push(null);
  if (pages > 1) out.push(pages);
  return out;
}

/**
 * Moving between the pages of a long list. Shown only when there is more than one page.
 * On a narrow screen the numbers give way to "3 / 200" between the two arrows.
 */
export function Pager({
  page,
  pages,
  onPage,
  label,
}: {
  page: number;
  pages: number;
  onPage: (page: number) => void;
  label: string;
}) {
  const t = useT();
  if (pages <= 1) return null;
  return (
    <nav className="pages" aria-label={label}>
      <button
        type="button"
        className="pages-step prev"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        aria-label={t('pager.prev')}
        title={t('pager.prev')}
      >
        <Chevron size={16} />
      </button>
      <ol>
        {pageNumbers(page, pages).map((n, i) =>
          n === null ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a gap holds only "…" (one after the first page, one before the last); which of the two is reused as the pages move changes nothing
            <li key={`gap-${i}`} className="gap" aria-hidden>
              …
            </li>
          ) : (
            <li key={n}>
              <button
                type="button"
                aria-current={n === page ? 'page' : undefined}
                aria-label={t('pager.page', { n })}
                onClick={() => onPage(n)}
              >
                {n}
              </button>
            </li>
          ),
        )}
      </ol>
      <span className="pages-at" aria-hidden>
        {page} / {pages}
      </span>
      <button
        type="button"
        className="pages-step"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        aria-label={t('pager.next')}
        title={t('pager.next')}
      >
        <Chevron size={16} />
      </button>
    </nav>
  );
}
