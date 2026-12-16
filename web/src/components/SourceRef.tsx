import { useT } from '../i18n';
import { type Named, type PlaceUnit, passageParts, shownDots } from '../passage';

/**
 * A passage as a reader looks it up: its source, the part of it, and where that is in the file,
 * "퀼론모빌리티 사업 현황 · 매출액 (슬라이드 3)". The part is the strongest; where it is, the quietest.
 * A passage with no name worth saying is named by its place: "자동차/로봇 · 3–5쪽".
 */
export function SourceRef({
  source,
  s,
  unit,
  className,
  bare = false,
}: {
  source: string;
  s: Named;
  unit: PlaceUnit;
  className?: string;
  /** The part and place alone, where the source is said once above a list of its passages. */
  bare?: boolean;
}) {
  const t = useT();
  const { name, place } = passageParts(t, s, unit, source);
  // The source's last word and the dot after it are one piece: the line breaks at the space before that word, never
  // between it and the dot, so no line starts with the dot (typeset.tsx says why it matters).
  const doc = shownDots(source);
  const cut = doc.lastIndexOf(' ') + 1;
  return (
    <span className={className ? `src-ref ${className}` : 'src-ref'}>
      {!bare && (
        <>
          <span className="src-doc">
            {doc.slice(0, cut)}
            <span className="nb">
              {doc.slice(cut)}
              <span className="src-sep" aria-hidden="true">
                {' ·'}
              </span>
            </span>
          </span>{' '}
        </>
      )}
      {name ? (
        <>
          <span className="src-name">{name}</span>
          {place && <span className="src-place"> ({place})</span>}
        </>
      ) : (
        <span className="src-name">{place || t('passage.unnamed')}</span>
      )}
    </span>
  );
}
