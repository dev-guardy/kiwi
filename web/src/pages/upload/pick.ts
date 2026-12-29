/**
 * The files a person hands the upload page: chosen one by one, chosen as a folder, or dropped
 * (files and folders together). Each comes with its path, so files of the same name in two
 * folders can be told apart before anything is sent.
 */
export interface Picked {
  file: File;
  /** "규정/2026/복무규정.hwp": the folders it was in, or only its name. */
  path: string;
  /** How many of the other files chosen were put into it (gather.ts). */
  holds?: number;
}

/** At most this many files are taken from one choice: a folder with tens of thousands of files is a mistake more often than a wish. */
export const PICK_CAP = 1000;

export interface Picking {
  picked: Picked[];
  /** More than PICK_CAP were there; only the first were taken. */
  capped: boolean;
}

export function fromList(list: FileList | File[]): Picking {
  const all = [...list];
  return {
    picked: all.slice(0, PICK_CAP).map((file) => ({ file, path: file.webkitRelativePath || file.name })),
    capped: all.length > PICK_CAP,
  };
}

const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));
const entriesOf = (reader: FileSystemDirectoryReader) =>
  new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));

/**
 * Everything dropped, folders walked to the bottom. The entries are taken from the event at
 * once: the browser empties a DataTransfer as soon as the drop handler returns.
 */
export async function fromDrop(dt: DataTransfer): Promise<Picking> {
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.length || entries.some((e) => !e)) return fromList(dt.files);
  const picked: Picked[] = [];
  let capped = false;
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (picked.length >= PICK_CAP) {
      capped = true;
      return;
    }
    if (entry.isFile) {
      const file = await fileOf(entry as FileSystemFileEntry);
      picked.push({ file, path: prefix + file.name });
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // A directory is read in batches (a hundred at a time in Chrome) until one comes back empty.
    for (let batch = await entriesOf(reader); batch.length; batch = await entriesOf(reader)) {
      for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      if (capped) return;
    }
  };
  for (const e of entries) await walk(e!, '');
  return { picked, capped };
}

/** The folders of a path, without the name: "규정/2026". */
export const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
