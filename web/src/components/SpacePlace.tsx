/**
 * The space a window is in, beside the logo: its name, opening the person's other spaces and the way to all of them.
 * Every way out of a space, and into another, loads the address anew (space.ts).
 */
import { useSession } from '../app';
import { useT } from '../i18n';
import type { SpaceList } from '../pages/spaces/model';
import { useRead } from '../reads';
import { SPACES_READ } from '../routes';
import { SPACE, spaceAddress } from '../space';
import { Check, Chevron, Globe, Rows } from './icons';
import { useMenu } from './useMenu';

export function SpacePlace() {
  const t = useT();
  const { space } = useSession();
  const { open, shown, leaving, toggle, box, onKeyDown, onBlur } = useMenu();
  const { data } = useRead<SpaceList>(open ? SPACES_READ : null, { keep: true });
  // An administrator may stand in a space that is none of theirs: it is named here all the same.
  const others = data?.spaces.filter((s) => s.id !== SPACE) ?? [];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard events from the menu and its trigger
    <div className="usermenu space-place" ref={box} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={t('space.switch')}>
        <span className="space-place-name">{space?.name ?? ''}</span>
        <Chevron size={13} />
      </button>
      {shown && (
        <div
          className="menu"
          role="menu"
          aria-label={t('space.switch')}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          {space && (
            <a href={spaceAddress(space.id)} role="menuitem" aria-current="true">
              <span className="grow">{space.name}</span>
              <Check size={15} />
            </a>
          )}
          {others.map((s) => (
            <a key={s.id} href={spaceAddress(s.id)} role="menuitem">
              <span className="grow">{s.name}</span>
            </a>
          ))}
          <hr className="sep" />
          <a href="/spaces" role="menuitem">
            <Rows size={16} /> {t('space.all')}
          </a>
          <a href="/" role="menuitem">
            <Globe size={16} /> {t('space.out')}
          </a>
        </div>
      )}
    </div>
  );
}
