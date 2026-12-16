/**
 * How large the interface is drawn, chosen by the reader and kept on this device.
 *
 * Every length in the stylesheets is in rem, so one factor on the root size scales text, controls
 * and spacing together. `standard` is no factor at all: the browser's own setting and the
 * screen's width decide (see `html` in styles.css).
 */
export type TextSize = 'small' | 'standard' | 'large';
export const TEXT_SIZES: TextSize[] = ['small', 'standard', 'large'];

const KEY = 'kiwi.text';

export function textSize(): TextSize {
  let saved: string | null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    saved = document.documentElement.dataset.text ?? null;
  }
  return saved === 'small' || saved === 'large' ? saved : 'standard';
}

/** Put the choice on the root element, where the stylesheet reads it. Called once before the first paint. */
export function applyTextSize(size: TextSize = textSize()): void {
  if (size === 'standard') delete document.documentElement.dataset.text;
  else document.documentElement.dataset.text = size;
}

export function setTextSize(size: TextSize): void {
  try {
    if (size === 'standard') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, size);
  } catch {
    // Applied below even when storage is unavailable.
  }
  applyTextSize(size);
  // Whatever measured itself in pixels (the office's canvas) measures again.
  window.dispatchEvent(new Event('resize'));
}
