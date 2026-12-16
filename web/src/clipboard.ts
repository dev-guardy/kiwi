/**
 * Puts text on the clipboard. The clipboard API is there only on https (or localhost), and a browser may refuse it; an
 * intranet served over plain http still has the older copy command. That one selects a hidden box for a moment, in an
 * open modal sheet when there is one (the rest of the page is inert then and cannot be selected), and the focus it
 * takes is given back.
 */
export function copyText(text: string): Promise<void> {
  const older = () => {
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.className = 'sr-only';
    (document.querySelector('dialog:modal') ?? document.body).append(box);
    box.select();
    const done = document.execCommand('copy');
    box.remove();
    back?.focus({ preventScroll: true });
    return done ? Promise.resolve() : Promise.reject(new Error('copy refused'));
  };
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(older);
  return older();
}
