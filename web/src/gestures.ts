import { useEffect, useRef } from 'react';

/** The rows that scroll sideways, which a mouse may drag along (their edges fade where there is more: styles.css). */
const STRIPS =
  '.tabs, .office-scroll, .figure-pack .strip, .facet ul, .across-cards ul, .wiki-kinds.across ul, .blogger-cards ul, .blog-cats.across ul, .board-list, .filter-chips, .post-hits, .doc-tabs';

/** Horizontal strips keep native wheel, trackpad and keyboard scrolling. A mouse only
 * captures a strip after it has travelled, so pressing a tab is still an ordinary click.
 * Reading surfaces stay selectable. Never turn a selection or pan into an activation. */
export function usePointerGestures() {
  useEffect(() => {
    let press: { id: number; x: number; y: number; strip: HTMLElement | null; left: number; moved: boolean } | null =
      null;
    let suppress = false;
    const release = () => {
      const strip = press?.strip;
      if (strip && press) {
        delete strip.dataset.panning;
        if (strip.hasPointerCapture(press.id)) strip.releasePointerCapture(press.id);
      }
      press = null;
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
      release();
      suppress = false;
      if (e.target.closest('input, textarea, select, [contenteditable="true"], [role="slider"]')) return;
      const area = e.pointerType === 'mouse' ? e.target.closest<HTMLElement>(STRIPS) : null;
      const strip = area && area.scrollWidth > area.clientWidth + 1 ? area : null;
      if (!strip && !e.target.closest('button, a, summary, [role="option"], dialog, canvas, label, .docs-entry'))
        return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, strip, left: strip?.scrollLeft ?? 0, moved: false };
    };
    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (!press.moved && Math.hypot(dx, dy) < 6) return;
      const { strip } = press;
      if (
        !press.moved &&
        strip?.isConnected &&
        Math.abs(dx) > Math.abs(dy) &&
        !strip.hasPointerCapture(e.pointerId) &&
        e.buttons === 1
      ) {
        strip.setPointerCapture(e.pointerId);
        strip.dataset.panning = '';
      }
      press.moved = true;
      if (strip?.dataset.panning !== undefined) strip.scrollLeft = press.left - dx;
    };
    const up = (e: PointerEvent) => {
      if (press?.id !== e.pointerId) return;
      const distance = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      // A short drag can select a single letter. A subsequent click at rest must still work.
      const selecting =
        distance > 0 &&
        e.target instanceof Element &&
        e.target.closest('.docs-entry') &&
        !window.getSelection()?.isCollapsed;
      suppress = press.moved || distance >= 6 || !!selecting;
      release();
    };
    const click = (e: MouseEvent) => {
      if (!suppress || e.detail === 0 || e.button !== 0) return;
      suppress = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const preventNativeDrag = (e: DragEvent) => {
      if (press?.strip) e.preventDefault();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    window.addEventListener('dragstart', preventNativeDrag, true);
    window.addEventListener('click', click, true);
    return () => {
      release();
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
      window.removeEventListener('dragstart', preventNativeDrag, true);
      window.removeEventListener('click', click, true);
    };
  }, []);
}

/** Both ends of the gesture must be on the backdrop. Padding, scrollbars and
 * selecting text past the edge of the dialog should all leave the dialog open. */
export function useBackdrop(close: () => void, enabled = true) {
  const pressed = useRef(false);
  const outside = (e: React.MouseEvent<HTMLDialogElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return (
      e.button === 0 &&
      e.target === e.currentTarget &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    );
  };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLDialogElement>) => {
      pressed.current = enabled && outside(e);
    },
    onPointerCancel: () => {
      pressed.current = false;
    },
    onClick: (e: React.MouseEvent<HTMLDialogElement>) => {
      if (enabled && pressed.current && outside(e)) close();
      pressed.current = false;
    },
  };
}
