/** Where the files of a space stand, in words. */
import type { Translate } from '../../i18n';
import { lossName } from '../source/words';
import { type SpaceCount, type SpaceFile, underWay } from './model';

/** "12 files, all ready"; "12 files, 9 ready"; "No files yet". */
export function countWords(t: Translate, c: SpaceCount): string {
  if (c.files === 0) return t('space.count.none');
  const ready = c.ready + c.partly;
  if (ready === c.files) return t.n('space.count.all', c.files);
  if (c.waiting + c.reading > 0) return t.n('space.count.reading', c.files, { ready });
  return t.n('space.count.some', c.files, { ready });
}

/** Where one file stands. */
export function stateWords(t: Translate, f: SpaceFile): string {
  if (f.state === 'ready') return t(f.writing ? 'space.file.readyWriting' : 'space.file.ready');
  return t(`space.file.${f.state}`);
}

/** Reasons that come to one thing for whoever added the file: what stood in pictures is missing. */
const OF_PICTURES = new Set(['scans_unread', 'pages_unread', 'figures_unread', 'slides_image_only', 'needs_ocr']);

/** Why a file was read in part or not at all, where the reading said. */
export function whyWords(t: Translate, f: SpaceFile): string {
  if (underWay(f) || f.state === 'ready' || !f.reason) return '';
  if (f.reason === 'index') return t('space.file.why.index');
  if (OF_PICTURES.has(f.reason)) return t('space.file.why.pictures');
  // The reading's own status, given where it named no reason, says no more than the state does.
  return ['partial', 'failed', 'ok'].includes(f.reason) ? '' : lossName(t, f.reason);
}
