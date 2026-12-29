/**
 * Files dragged in from the desktop onto any part of the page (the drive, the upload page, a space). A drop is taken
 * wherever it lands: one that missed a box would be left to the browser, which opens the file in place of the page and
 * stops any transfer under way.
 */
import { useEffect, useRef, useState } from 'react';
import { fromDrop, type Picking } from './pick';

const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
/** Some systems end a drag without a last "leave": it is taken to have gone if nothing has moved for this long. */
const GONE_MS = 900;

/** Whether files are over the page now. `onFail` is told when what was dropped could not be read. */
export function useFileDrop(on: boolean, onDrop: (p: Picking) => void, onFail?: () => void): boolean {
  const [over, setOver] = useState(false);
  const take = useRef({ onDrop, onFail });
  take.current = { onDrop, onFail };
  useEffect(() => {
    if (!on) return;
    let live = true;
    let depth = 0;
    let gone = 0;
    const end = () => {
      window.clearTimeout(gone);
      depth = 0;
      setOver(false);
    };
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (carriesFiles(e) && depth && --depth === 0) end();
    };
    const move = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      setOver(true);
      window.clearTimeout(gone);
      gone = window.setTimeout(end, GONE_MS);
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      end();
      void fromDrop(e.dataTransfer).then(
        (p) => live && take.current.onDrop(p),
        () => live && take.current.onFail?.(),
      );
    };
    const heard = { dragenter: enter, dragleave: leave, dragover: move, drop, dragend: end, blur: end } as const;
    for (const [type, fn] of Object.entries(heard)) window.addEventListener(type, fn as EventListener);
    return () => {
      live = false;
      window.clearTimeout(gone);
      for (const [type, fn] of Object.entries(heard)) window.removeEventListener(type, fn as EventListener);
      setOver(false);
    };
  }, [on]);
  return over;
}
