/**
 * Whether the original may be shown, asked where files are handed in and where the drive changes it.
 *
 * A file that may not be is worked from like any other: the wiki, the blog and the community are written from it, for
 * the same readers. What is written neither names it nor leads to it, and the file itself is opened only by whoever
 * handed it in and by administrators (server/src/drive/security.ts, setShown).
 */
import { useId, useState } from 'react';
import { useT } from '../../i18n';

/**
 * What was answered last in this window: files are handed in one lot after another, and the second lot of files that may
 * not be shown is not to be shown because nobody thought of saying so again. A new window starts from showing them.
 */
let last = true;

export function useShown(): [boolean, (shown: boolean) => void] {
  const [shown, set] = useState(last);
  return [
    shown,
    (v) => {
      last = v;
      set(v);
    },
  ];
}

export function ShownChoice({
  shown,
  onChange,
  disabled,
}: {
  shown: boolean;
  onChange: (shown: boolean) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <label className="shown-choice">
      <input
        type="checkbox"
        checked={shown}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-describedby={`${id}-${shown ? 'on' : 'off'}`}
      />
      <span className="shown-choice-name">{t('files.shown')}</span>
      {/* Both answers hold the same place, so that nothing below moves when one takes the other's. */}
      <span className="shown-choice-said">
        <span id={`${id}-on`} data-said={shown ? '' : undefined} aria-hidden={!shown}>
          {t('files.shown.on')}
        </span>
        <span id={`${id}-off`} data-said={shown ? undefined : ''} aria-hidden={shown}>
          {t('files.shown.off')}
        </span>
      </span>
    </label>
  );
}
