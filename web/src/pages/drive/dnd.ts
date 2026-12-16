/**
 * Dragging in the drive: folders and sources moved onto a folder, and files from the desktop dropped
 * onto the page or onto a folder to be uploaded there.
 *
 * While something is dragged, the browser lets a drop target see only the kinds of data being dragged,
 * not the data. What is being moved inside the drive is therefore kept here from the moment the drag
 * starts, so that a folder can say at once whether it takes it: not a folder into itself, and never
 * into another collection (a collection decides who may read a source; moving between them is an
 * administrator's decision, made elsewhere).
 */
import type { DragEvent } from 'react';
import { fromDrop, type Picking } from '../upload/pick';
import type { Area } from './model';

/** The kind of data a drag inside the drive carries. */
export const DRIVE_DRAG = 'application/x-kiwi-drive';

/**
 * Where something can be dropped: a folder of a collection, or (folder null) the top of one of its areas: the
 * folders the agents keep, or the files handed in.
 */
export interface Target {
  collection: string;
  folder: string | null;
  name: string;
  area: Area;
}

export const targetKey = (t: Pick<Target, 'collection' | 'folder' | 'area'>) =>
  `${t.collection}:${t.folder ?? `(${t.area})`}`;

export interface Dragging {
  collection: string;
  keys: string[];
}

/** Whether a drag carries files from outside the page. */
export const carriesFiles = (e: DragEvent | globalThis.DragEvent) =>
  !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
export const carriesItems = (e: DragEvent | globalThis.DragEvent) =>
  !!e.dataTransfer && [...e.dataTransfer.types].includes(DRIVE_DRAG);

/** The files of a drop, folders walked to the bottom: taken at once, the browser empties the drop when the handler returns. */
export const picked = (e: DragEvent): Promise<Picking> => fromDrop(e.dataTransfer);
