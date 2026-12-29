/**
 * The drive's pictures of things: a folder (a person's, the agents', or one that marks what is dropped
 * in it with security groups), a file by its format, and the coloured marks of security groups.
 *
 * Drawn as SVG with the colours of the theme (styles.css: `--folder-*`, `--tag-*`), so they follow
 * light and dark and stay sharp at any size. They are pictures only: what they say is said in words
 * beside them, or in their label.
 */
import { useId } from 'react';
import { Eye } from '../../components/icons';
import { useT } from '../../i18n';
import type { DriveGroup, GroupColor } from './model';

/** A folder. `kind`: whose it is; `colors`: the groups a security folder marks with, as bands along its foot. */
export function FolderGlyph({
  kind,
  colors = [],
  size = 56,
}: {
  kind: 'person' | 'agent' | 'secure';
  colors?: readonly GroupColor[];
  size?: number;
}) {
  const bands = colors.slice(0, 4);
  const foot = useId();
  return (
    <svg
      className={`glyph-folder is-${kind}`}
      width={size}
      height={Math.round(size * 0.8125)}
      viewBox="0 0 64 52"
      aria-hidden
      focusable="false"
    >
      <path
        className="glyph-folder-back"
        d="M4 8a4 4 0 0 1 4-4h14.3a4 4 0 0 1 3.1 1.5L28.6 9H56a4 4 0 0 1 4 4v31a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"
      />
      <g className="glyph-folder-front">
        <path d="M3 17a4 4 0 0 1 4-4h50a4 4 0 0 1 4 4v27a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4z" />
        <path className="glyph-folder-lip" d="M7 14h50" />
        {kind === 'agent' && (
          // The agents' mark: a four-pointed spark, where a desktop folder would carry its badge.
          <path
            className="glyph-folder-spark"
            d="M48 30.5c.5 3.4 1.6 4.5 5 5-3.4.5-4.5 1.6-5 5-.5-3.4-1.6-4.5-5-5 3.4-.5 4.5-1.6 5-5z"
          />
        )}
        {kind === 'secure' && (
          <>
            <path
              className="glyph-folder-lock"
              d="M28.5 28.5v-2.2a3.5 3.5 0 0 1 7 0v2.2M27 28.5h10a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H27a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1z"
            />
            {bands.length > 0 && (
              <g clipPath={`url(#${CSS.escape(foot)})`}>
                {bands.map((c, i) => (
                  <rect
                    // biome-ignore lint/suspicious/noArrayIndexKey: two groups may share a colour; the band's place is what it is
                    key={i}
                    className={`glyph-band tag-${c}`}
                    x={3 + (58 / bands.length) * i}
                    y={42}
                    width={58 / bands.length}
                    height={6}
                  />
                ))}
              </g>
            )}
          </>
        )}
      </g>
      <defs>
        <clipPath id={foot}>
          <path d="M3 40h58v4a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4z" />
        </clipPath>
      </defs>
    </svg>
  );
}

/** The family a file's format belongs to, which gives its label its colour. */
const FAMILY: Record<string, GroupColor> = {
  pdf: 'rose',
  hwp: 'teal',
  hwpx: 'teal',
  doc: 'blue',
  docx: 'blue',
  odt: 'blue',
  rtf: 'blue',
  xls: 'pine',
  xlsx: 'pine',
  csv: 'pine',
  ods: 'pine',
  ppt: 'amber',
  pptx: 'amber',
  odp: 'amber',
  html: 'violet',
  htm: 'violet',
  web: 'violet',
  png: 'brown',
  jpg: 'brown',
  jpeg: 'brown',
  gif: 'brown',
  webp: 'brown',
  tif: 'brown',
  tiff: 'brown',
  image: 'brown',
  hwp3: 'teal',
  tsv: 'pine',
  audio: 'violet',
  video: 'violet',
};

/** Formats whose name is not what their files are called: a picture of any kind, the old word processor files. */
const LABEL: Record<string, string> = { image: 'img', hwp3: 'hwp', audio: 'rec', video: 'vid' };

/** A file, labelled with its format ('PDF', 'HWP'…). Small sizes keep the label's colour and drop its letters. */
export function FileGlyph({ format, size = 56 }: { format: string | null | undefined; size?: number }) {
  const f = (format ?? '').toLowerCase();
  const family = FAMILY[f] ?? 'slate';
  const label = (LABEL[f] ?? f.slice(0, 4)).toUpperCase();
  const small = size < 32;
  return (
    <svg
      className="glyph-file"
      width={Math.round(size * 0.8)}
      height={size}
      viewBox="0 0 48 60"
      aria-hidden
      focusable="false"
    >
      <path className="glyph-file-page" d="M7 2h24.5L44 14.5V54a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4z" />
      <path className="glyph-file-fold" d="M31.5 2v8.5a4 4 0 0 0 4 4H44" />
      {!small && (
        <g className="glyph-file-lines">
          <rect x="10" y="20" width="22" height="2.4" rx="1.2" />
          <rect x="10" y="26" width="26" height="2.4" rx="1.2" />
          <rect x="10" y="32" width="18" height="2.4" rx="1.2" />
        </g>
      )}
      <rect
        className={`glyph-file-label tag-${family}`}
        x="0"
        y={small ? 38 : 40}
        width="34"
        height={small ? 14 : 13}
        rx="3"
      />
      {!small && label && (
        <text className="glyph-file-text" x="17" y="49.6" textAnchor="middle" fontSize="8.4" fontWeight="700">
          {label}
        </text>
      )}
    </svg>
  );
}

/** The marks of a source's security groups: a dot of each group's colour, named in its label. */
export function GroupDots({ groups, max = 4 }: { groups: readonly DriveGroup[]; max?: number }) {
  const t = useT();
  if (groups.length === 0) return null;
  const names = groups.map((g) => g.name).join(', ');
  return (
    <span className="group-dots" role="img" aria-label={t('drive.security.marked', { names })} title={names}>
      {groups.slice(0, max).map((g) => (
        <span key={g.id} className={`group-dot tag-${g.color}`} />
      ))}
      {groups.length > max && <span className="group-dots-more">+{groups.length - max}</span>}
    </span>
  );
}

/** A source worked from and shown to nobody (pages/upload/shown.tsx). */
export function NotShown() {
  const t = useT();
  return (
    <span className="not-shown" role="img" aria-label={t('drive.shown.mark')} title={t('drive.shown.mark')}>
      <Eye closed size={14} />
    </span>
  );
}

/** A group by name, with its colour: in a folder's head, in a source's details. */
export function GroupChip({ group }: { group: DriveGroup }) {
  return (
    <span className="group-chip">
      <span className={`group-dot tag-${group.color}`} aria-hidden />
      {group.name}
    </span>
  );
}
