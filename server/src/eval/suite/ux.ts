/**
 * The way through for a first user: every file handed in becomes a page they can open, and an
 * edit they make completes. The demo goes through the API the web app uses; the screens
 * themselves are not driven here.
 */
import { type CheckResult, type Evidence, result } from './types.ts';
import { readable, type World } from './world.ts';

export async function checkUx(w: World): Promise<CheckResult[]> {
  const written = new Set(
    readable(w)
      .filter((p) => p.kind === 'doc')
      .map((p) => p.topic_document_id),
  );
  const evidence: Evidence[] = [];
  for (const f of w.files.values()) {
    if (f.expect.duplicate_of || !f.version) continue;
    const doc = f.version.document_id;
    const readableStatus = f.version.status !== 'failed';
    if (!readableStatus) {
      evidence.push({
        label: f.name,
        detail: `not read (${f.version.extraction?.status ?? f.version.status}): the file list says why`,
      });
      continue;
    }
    evidence.push({
      label: f.name,
      detail: doc && written.has(doc) ? 'has its page' : 'read, but no page was written for it',
      ok: !!doc && written.has(doc),
    });
  }
  const bad = evidence.filter((e) => e.ok === false).length;
  const edit = w.run?.control.edit;
  return [
    result({
      area: 'ux',
      id: 'ux.every_file_a_page',
      title: 'Every file read becomes a page',
      status: bad ? 'fail' : 'pass',
      summary: `${evidence.filter((e) => e.ok).length}/${evidence.filter((e) => e.ok !== undefined).length} files read have their page`,
      evidence,
      meaning: 'model',
    }),
    result({
      area: 'ux',
      id: 'ux.edit_completes',
      title: 'An edit through the API completes',
      status: !edit ? 'skipped' : edit.error || !edit.edit_revision_id ? 'fail' : 'pass',
      summary: !edit
        ? 'the demo run did not edit a page'
        : edit.error
          ? edit.error
          : `edited "${edit.title}" (the web editor's own requests: source, save, revert)`,
      meaning: 'deterministic',
    }),
  ];
}
