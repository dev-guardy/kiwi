import { diffLines } from 'diff';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, type Article, type ArticleSource, get, post, type Segment } from '../api';
import { useSession } from '../app';
import { ArticleBody, type CiteApi, citationOrder, Inline } from '../components/ArticleBody';
import { Alert, Book, Chevron, Pencil } from '../components/icons';
import { MergeView, type Text } from '../components/MergeView';
import { LocksPanel, useLocks } from '../components/SectionLocks';
import { SegText } from '../components/SegText';
import { Empty, Time } from '../components/ui';
import { announceEditing, clearDraft, type Draft, readDraft, writeDraft } from '../drafts';
import { useT } from '../i18n';
import { conflicts, merge1, merge3 } from '../merge3';
import { Sliding } from '../motion';

/**
 * The editor of a page.
 *
 * A plain text area over the page's own notation, with a preview drawn by the same
 * component that draws the page. Citations are numbers into the source list beside the
 * text; the list is fixed for the length of the edit, so a number keeps its meaning even
 * when someone else saves in the meantime (their sources are added to the end).
 *
 * Nothing typed is lost: the draft is kept in the browser (drafts.ts) until it is saved or
 * given up, through a closed tab or a crash, and leaving the page with unsaved text asks first.
 * A draft written on a revision the page has since moved on from is never dropped: it is offered
 * back, to be put together with the page as it is now (MergeView), kept as it is, or given up with
 * a moment to undo. A save that finds the page moved on goes through the same merge.
 */

type Source = ArticleSource['sources'][number];
type Conflict = ArticleSource;

/**
 * A draft found on a revision the page has moved on from, with the three texts it is put together
 * from, all numbered as the draft is: the revision it was opened on (`base`), the one its text stands
 * on (`start`), and the page now (`current`). `failed`: those could not be read (a revision gone, or
 * no longer readable by this person); the text can still be copied.
 */
type Recovery =
  { draft: Draft; base: ArticleSource; start: ArticleSource; current: ArticleSource } | { draft: Draft; failed: true };

/** An open merge: the text the edit started from, the edit, and the newer revision. */
interface Merging {
  labels: { base: string; mine: string; theirs: string };
  base: Text;
  mine: Text;
  theirs: Conflict;
  /** What applying it does: take up a recovered draft, or answer a save that found the page moved on. */
  then: 'recovery' | 'conflict';
}

/** How long a draft given up can be taken back. */
const UNDO_MS = 10_000;

/** "[3]" or "[3, 5]" by itself; a backslash before it makes it plain text. Mirrors the server (api/edit.ts). */
const BRACKETED = /(\\)?(?<!\[)\[(\d+(?:\s*[,，]\s*\d+)*)\](?![(\]])/g;

/** Editor notation → the stored notation the renderer reads. Numbers that are not in the list are left as typed and reported. */
function toStored(text: string, idOf: (n: number) => string | undefined): { text: string; unknown: string[] } {
  const unknown = new Set<string>();
  const out = text
    .replace(BRACKETED, (whole, escaped: string | undefined, numbers: string) => {
      if (escaped) return `[${numbers}]`;
      return (
        numbers
          .split(/\s*[,，]\s*/)
          .map((n) => {
            const id = idOf(Number(n));
            if (!id) unknown.add(n);
            return id ? `[@${id}]` : '';
          })
          .join('') || whole.replace(/^\[/, '\\[')
      );
    })
    // Named in the language the pages are written in (server: content words `embed`, `calc`).
    .replace(/\{\{calc\s*[:：]\s*([^{}]*?)\s*\}\}/gi, '{{계산:$1}}')
    .replace(/\{\{(?:원문|source)\s*[:：]\s*(\d+)\s*\}\}/gi, (_, n: string) => {
      const id = idOf(Number(n));
      if (!id) unknown.add(n);
      return id ? `{{원문:${id}}}` : '';
    });
  return { text: out, unknown: [...unknown] };
}

/** Replace the selection through the browser's own editing, so that undo keeps working. */
function insert(el: HTMLTextAreaElement, text: string, select?: [number, number]) {
  el.focus();
  const start = el.selectionStart;
  if (!document.execCommand('insertText', false, text)) {
    el.setRangeText(text, start, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (select) el.setSelectionRange(start + select[0], start + select[1]);
}

/** Put `before` and `after` around the selection; with nothing selected, around a placeholder that is left selected. */
function wrap(el: HTMLTextAreaElement, before: string, after: string, placeholder: string) {
  const picked = el.value.slice(el.selectionStart, el.selectionEnd) || placeholder;
  insert(el, `${before}${picked}${after}`, [before.length, before.length + picked.length]);
}

/** Change the start of every selected line. */
function prefixLines(el: HTMLTextAreaElement, change: (line: string) => string) {
  const from = el.value.lastIndexOf('\n', el.selectionStart - 1) + 1;
  const end = el.value.indexOf('\n', el.selectionEnd);
  const to = end < 0 ? el.value.length : end;
  el.setSelectionRange(from, to);
  const next = el.value.slice(from, to).split('\n').map(change).join('\n');
  insert(el, next, [0, next.length]);
}

/** A new row under the cursor, with as many cells as the table it stands in; a small table where there is none. */
function tableRow(el: HTMLTextAreaElement) {
  const lineStart = el.value.lastIndexOf('\n', el.selectionStart - 1) + 1;
  const lineEnd = el.value.indexOf('\n', el.selectionStart);
  const line = el.value.slice(lineStart, lineEnd < 0 ? el.value.length : lineEnd);
  const at = lineEnd < 0 ? el.value.length : lineEnd;
  el.setSelectionRange(at, at);
  if (/^\s*\|.*\|\s*$/.test(line)) {
    const cells = line.trim().slice(1, -1).split('|').length;
    insert(el, `\n|${'  |'.repeat(cells)}`, [3, 3]);
  } else
    insert(el, `${line.trim() ? '\n\n' : ''}|  |  |\n| --- | --- |\n|  |  |`, [
      line.trim() ? 4 : 2,
      line.trim() ? 4 : 2,
    ]);
}

export function EditPage() {
  const { id = '' } = useParams();
  const t = useT();
  const navigate = useNavigate();
  const { user, canEdit, signIn } = useSession();
  // The revision the edit was opened on: its numbering is the one the text's citations use.
  const [source, setSource] = useState<ArticleSource | null>(null);
  const [article, setArticle] = useState<Article | null>(null);
  const [failed, setFailed] = useState(false);
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  // Newer revisions shown to the editor after a conflict, oldest first; the last one is saved over.
  const [seen, setSeen] = useState<string[]>([]);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [askedForNote, setAskedForNote] = useState(false);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [restored, setRestored] = useState<Draft | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [merging, setMerging] = useState<Merging | null>(null);
  // A draft just given up, for a moment, with what brings it back.
  const [discarded, setDiscarded] = useState<{ undo: () => void } | null>(null);
  const [otherTab, setOtherTab] = useState(false);
  const [kept, setKept] = useState<{ at: number } | 'failed' | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const sourceList = useRef<HTMLElement>(null);
  // The newer revision this text was last merged into, if any.
  const lastSeen = useRef<Conflict | null>(null);
  // Set once the edit is saved or given up, so that leaving is not questioned.
  const done = useRef(false);
  // While a draft found on an older revision waits for its person, the stored one is left as it is.
  const hold = useRef(false);
  const locks = useLocks(id, article?.ai, (ai) => setArticle((a) => (a ? { ...a, ai } : a)));

  /** Stand on these revisions with this text: `base` numbers it, `seen` were merged in since, `current` brings its sources. */
  const adopt = useCallback(
    (o: {
      base: ArticleSource;
      seen: string[];
      current: ArticleSource;
      last: ArticleSource | null;
      text: { summary: string; body: string; note: string };
    }) => {
      setSource(o.base);
      setSeen(o.seen);
      lastSeen.current = o.last;
      setSources(o.current.sources);
      setSummary(o.text.summary);
      setBody(o.text.body);
      setNote(o.text.note);
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads the page and its draft once for each page; adopt never changes, and t only words the window's title: a change of language must not load the text again over what is being written
  useEffect(() => {
    if (!canEdit) return;
    let alive = true;
    const src = (q = '') => get<ArticleSource>(`/api/articles/${id}/source${q}`);
    void (async () => {
      let s: ArticleSource;
      try {
        const [now, a] = await Promise.all([src(), get<Article>(`/api/articles/${id}`)]);
        if (!alive) return;
        s = now;
        setArticle(a);
        document.title = `${t('edit.title', { title: s.short_title })} · KiWi`;
      } catch {
        if (alive) setFailed(true);
        return;
      }
      const fresh = { base: s, seen: [], current: s, last: null, text: { summary: s.summary, body: s.body, note: '' } };
      const draft = readDraft(id);
      if (
        !draft ||
        (draft.base === s.revision_id &&
          draft.seen.length === 0 &&
          draft.body === s.body &&
          draft.summary === s.summary &&
          !draft.note)
      ) {
        if (draft) clearDraft(id);
        return adopt(fresh);
      }
      // Written on the revision the page still shows: taken up again as it was.
      if (draft.base === s.revision_id && draft.seen.length === 0) {
        adopt({ ...fresh, text: draft });
        return setRestored(draft);
      }
      // Written on an older revision, or merged with newer ones: read against the list its numbers belong to.
      hold.current = true;
      adopt(fresh);
      try {
        const chain = [draft.base, ...draft.seen];
        const base = await src(`?rev=${encodeURIComponent(draft.base)}`);
        const start = draft.seen.length
          ? await src(
              `?rev=${encodeURIComponent(chain.at(-1)!)}&after=${chain.slice(0, -1).map(encodeURIComponent).join(',')}`,
            )
          : base;
        const current = await src(`?after=${chain.map(encodeURIComponent).join(',')}`);
        if (!alive) return;
        if (current.revision_id === start.revision_id) {
          // The page has not moved since the draft was last kept.
          hold.current = false;
          adopt({ base, seen: draft.seen, current, last: draft.seen.length ? start : null, text: draft });
          return setRestored(draft);
        }
        setRecovery({ draft, base, start, current });
      } catch {
        if (alive) setRecovery({ draft, failed: true });
      }
    })();
    return () => {
      alive = false;
    };
  }, [id, canEdit]);

  // Another tab editing the same page is said here, and there.
  useEffect(() => (canEdit ? announceEditing(id, setOtherTab) : undefined), [id, canEdit]);

  // A draft given up can be taken back for a moment.
  useEffect(() => {
    if (!discarded) return;
    const timer = window.setTimeout(() => setDiscarded(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [discarded]);

  const dirty = !!source && (body !== source.body || summary !== source.summary || note.trim() !== '');
  const changed = !!source && (body !== source.body || summary !== source.summary || seen.length > 0);

  // The draft follows the text, a moment behind.
  // biome-ignore lint/correctness/useExhaustiveDependencies: recovery is the trigger: settling a found draft lifts the hold (a ref), and the draft is then written for the text as it stands
  useEffect(() => {
    if (!source || done.current || hold.current) return;
    const timer = setTimeout(() => {
      if (done.current) return;
      if (!(dirty || changed)) {
        clearDraft(id);
        return setKept(null);
      }
      const ok = writeDraft(id, {
        v: 2,
        base: source.revision_id,
        base_seq: source.seq,
        seen,
        seq: lastSeen.current?.seq ?? source.seq,
        at: Date.now(),
        title: source.short_title,
        summary,
        body,
        note,
      });
      setKept(ok ? { at: Date.now() } : 'failed');
    }, 400);
    return () => clearTimeout(timer);
  }, [id, source, seen, summary, body, note, dirty, changed, recovery]);

  // Leaving with unsaved text asks first: closing the tab, and following a link inside the app.
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => {
      if (!done.current) e.preventDefault();
    };
    const click = (e: MouseEvent) => {
      if (done.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.origin !== window.location.origin || a.pathname === window.location.pathname)
        return;
      if (!window.confirm(t('edit.leave'))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty, t]);

  const leave = useCallback(
    (saved = false) => {
      done.current = true;
      // A draft found on an older revision that its person has not looked at yet stays.
      if (!hold.current) clearDraft(id);
      navigate(`/a/${id}`, { state: saved ? { saved: id } : null });
    },
    [id, navigate],
  );

  const idOf = useCallback((n: number) => sources.find((s) => s.n === n)?.segment_id, [sources]);
  const stored = useMemo(
    () => ({ summary: toStored(summary, idOf), body: toStored(body, idOf) }),
    [summary, body, idOf],
  );
  const unknown = useMemo(() => [...new Set([...stored.summary.unknown, ...stored.body.unknown])], [stored]);

  const save = useCallback(
    async (over = seen) => {
      if (!source || saving || unknown.length || (conflict && over === seen)) return;
      if (!changed && !checked) return setError(t('edit.unchanged'));
      if (!note.trim() && !askedForNote) return setAskedForNote(true);
      setSaving(true);
      setError('');
      try {
        await post(`/api/articles/${id}/edit`, {
          base_revision_id: source.revision_id,
          seen_revision_ids: over,
          summary,
          body,
          note: note.trim(),
          checked,
        });
        leave(true);
      } catch (e) {
        const now = e instanceof ApiError && e.status === 409 ? (e.data?.conflict as Conflict | undefined) : undefined;
        if (now) {
          setConflict(now);
          setShowChanges(false);
          setNotice(null);
        } else setError(e instanceof ApiError ? e.message : t('edit.not_allowed'));
        setSaving(false);
      }
    },
    [source, saving, unknown, conflict, changed, checked, note, askedForNote, seen, id, summary, body, leave, t],
  );

  /** Take the newer revision as the ground to stand on: its sources join the list, and it is the one saved over. */
  const accept = (now: Conflict) => {
    setSources(now.sources);
    setSeen((s) => [...s, now.revision_id]);
    setConflict(null);
    lastSeen.current = now;
    return [...seen, now.revision_id];
  };

  /** Put this edit together with the newer revision: at once where nothing collides, through the merge view where something does. */
  const merge = (now: Conflict) => {
    if (!source) return;
    // What the editor last started from: the opened revision, or the newer one already merged into.
    const from = lastSeen.current ?? source;
    const mine = { summary, body };
    const blocks = merge3(from.body.split('\n'), body.split('\n'), now.body.split('\n'));
    const lead = merge1(from.summary, summary, now.summary);
    if (conflicts(blocks) === 0 && lead.kind !== 'conflict') {
      setBody(blocks.flatMap((b) => (b.kind === 'conflict' ? b.mine : b.lines)).join('\n'));
      setSummary(lead.lines.join(' '));
      accept(now);
      return setNotice({ text: t('edit.conflict_merged', { seq: now.seq }) });
    }
    setMerging({
      labels: { base: `r${from.seq}`, mine: t('merge.mine'), theirs: `r${now.seq}` },
      base: from,
      mine,
      theirs: now,
      then: 'conflict',
    });
  };

  /** What applying the merge view does. */
  const applyMerge = (m: Merging, text: Text) => {
    setMerging(null);
    if (m.then === 'conflict') {
      setSummary(text.summary);
      setBody(text.body);
      accept(m.theirs);
      setNotice({ text: t('edit.conflict_merged', { seq: m.theirs.seq }) });
    } else if (recovery && !('failed' in recovery)) {
      hold.current = false;
      adopt({
        base: recovery.base,
        seen: [...recovery.draft.seen, recovery.current.revision_id],
        current: recovery.current,
        last: recovery.current,
        text: { ...text, note: recovery.draft.note },
      });
      setRecovery(null);
      setNotice({ text: t('edit.recover.merged', { seq: recovery.current.seq }) });
    }
    requestAnimationFrame(() => area.current?.focus());
  };

  /** Keep the draft's text as it is, as an edit of the page as it is now: saving it replaces what changed since. */
  const keepMine = (r: Extract<Recovery, { base: ArticleSource }>) => {
    hold.current = false;
    adopt({
      base: r.base,
      seen: [...r.draft.seen, r.current.revision_id],
      current: r.current,
      last: r.current,
      text: r.draft,
    });
    setRecovery(null);
    setNotice({ text: t('edit.recover.kept', { seq: r.current.seq, from: r.start.seq }), warn: true });
  };

  /** Give the found draft up; it can be taken back for a moment. */
  const discardFound = (r: Recovery) => {
    hold.current = false;
    clearDraft(id);
    setRecovery(null);
    setDiscarded({
      undo: () => {
        writeDraft(id, r.draft);
        hold.current = true;
        setRecovery(r);
        setDiscarded(null);
      },
    });
  };

  /** Give up a draft taken up on the current revision: the page's text comes back; the draft can be taken back for a moment. */
  const discardRestored = (d: Draft) => {
    if (!source) return;
    const text = { summary, body, note };
    const was = { seen, last: lastSeen.current, sources };
    setSummary(source.summary);
    setBody(source.body);
    setNote('');
    setSeen([]);
    lastSeen.current = null;
    setRestored(null);
    clearDraft(id);
    setDiscarded({
      undo: () => {
        setSummary(text.summary);
        setBody(text.body);
        setNote(text.note);
        setSeen(was.seen);
        lastSeen.current = was.last;
        setSources(was.sources);
        writeDraft(id, d);
        setRestored(d);
        setDiscarded(null);
      },
    });
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || !(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      if (!merging) void save();
    } else if (!saving && e.target === area.current && (key === 'b' || key === 'i')) {
      e.preventDefault();
      wrap(
        area.current!,
        key === 'b' ? '**' : '*',
        key === 'b' ? '**' : '*',
        t(key === 'b' ? 'edit.tool_bold' : 'edit.tool_italic'),
      );
    }
  };

  const cite = (n: number) => {
    setTab('write');
    requestAnimationFrame(() => area.current && insert(area.current, `[${n}]`));
  };

  // The preview is the page itself, drawn from the text as it stands.
  const preview = useMemo(() => {
    if (!article || tab !== 'preview') return null;
    const draft: Article = { ...article, summary: stored.summary.text, body: stored.body.text, human: [] };
    const order = citationOrder(draft.summary, draft.body);
    const numberOf = new Map(order.map((sid, i) => [sid, i + 1]));
    const segments = new Map(article.segments.map((s) => [s.id, s]));
    const api: CiteApi = {
      numberOf: (sid) => numberOf.get(sid),
      segment: (sid) => segments.get(sid),
      onHover: () => {},
      onOpen: () => {},
    };
    return { draft, api };
  }, [article, stored, tab]);

  const shownSources = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? sources.filter((s) => `${s.n} ${s.label} ${s.document_title}`.toLowerCase().includes(q)) : sources;
  }, [sources, filter]);
  const segmentText = useMemo(
    () => new Map<string, Segment>((article?.segments ?? []).map((s) => [s.id, s])),
    [article],
  );
  const severalDocuments = useMemo(() => new Set(sources.map((s) => s.document_title)).size > 1, [sources]);

  if (!user)
    return (
      <Blocked text={t('edit.sign_in')}>
        <button type="button" className="btn primary" onClick={signIn}>
          {t('edit.sign_in')}
        </button>
      </Blocked>
    );
  if (!canEdit || failed) return <Blocked text={t('edit.not_allowed')} />;
  if (!source)
    return (
      <div className="editor" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
        <div className="skeleton hist-wait-crumb" />
        <div className="skeleton hist-wait-title cmp-wait-title" />
        <div className="skeleton editor-wait" />
      </div>
    );

  const lines = body ? body.split('\n').length : 0;
  const tools: Array<[label: string, glyph: ReactNode, run: (el: HTMLTextAreaElement) => void]> = [
    [t('edit.tool_bold'), <b key="bold">B</b>, (el) => wrap(el, '**', '**', t('edit.tool_bold'))],
    [t('edit.tool_italic'), <i key="italic">I</i>, (el) => wrap(el, '*', '*', t('edit.tool_italic'))],
    [t('edit.tool_strike'), <s key="strike">S</s>, (el) => wrap(el, '~~', '~~', t('edit.tool_strike'))],
    [
      t('edit.tool_heading'),
      'H',
      (el) =>
        prefixLines(el, (l) =>
          /^###\s/.test(l) ? l.replace(/^###\s+/, '') : /^##\s/.test(l) ? `#${l}` : `## ${l.replace(/^#+\s*/, '')}`,
        ),
    ],
    [
      t('edit.tool_list'),
      '•',
      (el) => prefixLines(el, (l) => (/^\s*[-*+]\s/.test(l) ? l.replace(/^(\s*)[-*+]\s+/, '$1') : `- ${l}`)),
    ],
    [t('edit.tool_row'), '▦', tableRow],
    [t('edit.tool_link'), '[[ ]]', (el) => wrap(el, '[[', ']]', t('edit.tool_link'))],
  ];
  const standSeq = seen.length ? (lastSeen.current?.seq ?? source.seq) : source.seq;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the editor's shortcuts (save, bold, italic) are caught here as they come up from the fields inside it
    <div className="editor" aria-busy={saving} onKeyDown={onKey}>
      <header className="editor-head">
        <div className="crumb">
          <Link to={`/a/${id}`}>{source.short_title}</Link>
          <Chevron size={12} />
          <span>{t('edit.action')}</span>
        </div>
        <h1>
          <Pencil size={18} /> {t('edit.title', { title: source.short_title })}
        </h1>
        <span className="editor-base">{t('edit.base', { seq: standSeq })}</span>
      </header>

      {otherTab && (
        <div className="banner" role="status">
          <Alert size={16} />
          <span>{t('edit.otherTab')}</span>
        </div>
      )}

      {recovery && !merging && (
        <section className="editor-recover" aria-labelledby="editor-recover-title">
          <div className="editor-recover-text">
            <h2 id="editor-recover-title">
              <Alert size={16} aria-hidden /> {t('edit.recover.title')}
            </h2>
            <p>
              {'failed' in recovery
                ? t('edit.recover.failed', { seq: recovery.draft.seq || '?' })
                : t('edit.recover.body', { from: recovery.start.seq, now: recovery.current.seq })}
              {' · '}
              <Time iso={new Date(recovery.draft.at).toISOString()} />
            </p>
          </div>
          <div className="editor-recover-actions">
            {'failed' in recovery ? (
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(`${recovery.draft.summary}\n\n${recovery.draft.body}`)
                    .then(() => setNotice({ text: t('edit.recover.copied') }))
                }
              >
                {t('edit.recover.copy')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() =>
                    setMerging({
                      labels: {
                        base: `r${recovery.start.seq}`,
                        mine: t('merge.mine'),
                        theirs: `r${recovery.current.seq}`,
                      },
                      base: recovery.start,
                      mine: recovery.draft,
                      theirs: recovery.current,
                      then: 'recovery',
                    })
                  }
                >
                  {t('edit.recover.merge')}
                </button>
                <button type="button" className="btn small" onClick={() => keepMine(recovery)}>
                  {t('edit.recover.keep', { seq: recovery.current.seq })}
                </button>
              </>
            )}
            <button type="button" className="btn small ghost danger" onClick={() => discardFound(recovery)}>
              {t('edit.discard')}
            </button>
          </div>
        </section>
      )}

      {restored && !recovery && (
        <div className="banner info" role="status">
          <span>{t('edit.restored')}</span>
          <button type="button" className="btn small ghost" onClick={() => discardRestored(restored)}>
            {t('edit.discard')}
          </button>
        </div>
      )}

      {discarded && (
        <div className="banner info" role="status">
          <span>{t('edit.discarded')}</span>
          <button type="button" className="btn small ghost" onClick={discarded.undo}>
            {t('edit.undo')}
          </button>
        </div>
      )}

      {conflict && !merging && (
        <section className="editor-conflict" role="alert">
          <h2>
            <Alert size={16} /> {t('edit.conflict_title')}
          </h2>
          <p>
            {t('edit.conflict_body', {
              seq: conflict.seq,
              name: conflict.author_type === 'user' ? (conflict.author_name ?? '—') : t('edit.ai'),
            })}
          </p>
          <div className="editor-conflict-actions">
            <button
              type="button"
              className="btn small"
              aria-expanded={showChanges}
              onClick={() => setShowChanges(!showChanges)}
            >
              {t('edit.conflict_changes', { seq: (lastSeen.current ?? source).seq })}
            </button>
            <button type="button" className="btn small primary" onClick={() => merge(conflict)}>
              {t('edit.conflict_merge', { seq: conflict.seq })}
            </button>
            <button
              type="button"
              className="btn small danger"
              disabled={saving || !!unknown.length}
              onClick={() => void save(accept(conflict))}
            >
              {t('edit.conflict_overwrite', { seq: conflict.seq })}
            </button>
          </div>
          {showChanges && <Changes before={(lastSeen.current ?? source).body} after={conflict.body} />}
        </section>
      )}
      {notice && !merging && (
        <div className={`banner ${notice.warn ? '' : 'info'}`} role="status">
          <span>{notice.text}</span>
        </div>
      )}

      {merging ? (
        <MergeView
          labels={merging.labels}
          base={merging.base}
          mine={merging.mine}
          theirs={merging.theirs}
          onApply={(text) => applyMerge(merging, text)}
          onCancel={() => setMerging(null)}
        />
      ) : (
        <>
          <div className="editor-grid">
            <div className="editor-main">
              <div className="editor-bar">
                <Sliding
                  className="tabs"
                  role="tablist"
                  aria-label={t('edit.action')}
                  onKeyDown={(e) => {
                    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
                    e.preventDefault();
                    const next =
                      e.key === 'Home' ? 'write' : e.key === 'End' ? 'preview' : tab === 'write' ? 'preview' : 'write';
                    setTab(next);
                    e.currentTarget.querySelectorAll('button')[next === 'write' ? 0 : 1]?.focus();
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    tabIndex={tab === 'write' ? 0 : -1}
                    aria-selected={tab === 'write'}
                    className={tab === 'write' ? 'active' : ''}
                    onClick={() => setTab('write')}
                  >
                    <Pencil size={15} />
                    {t('edit.tab_write')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    tabIndex={tab === 'preview' ? 0 : -1}
                    aria-selected={tab === 'preview'}
                    className={tab === 'preview' ? 'active' : ''}
                    onClick={() => setTab('preview')}
                  >
                    <Book size={15} />
                    {t('edit.tab_preview')}
                  </button>
                </Sliding>
                {tab === 'write' && (
                  <div
                    className="editor-tools"
                    inert={saving || undefined}
                    role="toolbar"
                    aria-label={t('edit.tab_write')}
                  >
                    {tools.map(([label, glyph, run]) => (
                      <button
                        key={label}
                        type="button"
                        title={label}
                        aria-label={label}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => area.current && run(area.current)}
                      >
                        <span aria-hidden="true">{glyph}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      title={t('edit.tool_cite')}
                      onClick={() => sourceList.current?.querySelector<HTMLElement>('input, button.pick')?.focus()}
                    >
                      <span aria-hidden="true">[1]</span>
                      <span className="sr-only">{t('edit.tool_cite')}</span>
                    </button>
                  </div>
                )}
              </div>

              {tab === 'write' ? (
                <>
                  <label className="editor-lead">
                    <span>{t('edit.lead')}</span>
                    <textarea
                      rows={3}
                      readOnly={saving}
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      spellCheck={false}
                    />
                  </label>
                  <label className="editor-text">
                    <span className="sr-only">{t('edit.body')}</span>
                    <textarea
                      ref={area}
                      readOnly={saving}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      spellCheck={false}
                      // biome-ignore lint/a11y/noAutofocus: the editor the person has just opened starts in its text, unless a recovered draft waits to be looked at first
                      autoFocus={!recovery}
                    />
                  </label>
                  <p className="editor-note">{t('edit.marks_note')}</p>
                </>
              ) : (
                <div className="editor-preview">
                  {preview && (preview.draft.body.trim() || preview.draft.summary.trim()) ? (
                    <>
                      <p className="lead">
                        <Inline text={preview.draft.summary} article={preview.draft} api={preview.api} />
                      </p>
                      <ArticleBody article={preview.draft} api={preview.api} />
                    </>
                  ) : (
                    <p className="editor-note">{t('edit.preview_empty')}</p>
                  )}
                </div>
              )}
              {unknown.length > 0 && (
                <p className="form-error" role="status">
                  {t('edit.unknown_cites', { numbers: unknown.join(', ') })}
                </p>
              )}
            </div>

            <aside className="editor-sources" aria-label={t('edit.sources')} ref={sourceList}>
              {locks.api && article?.ai && <LocksPanel ai={article.ai} api={locks.api} />}
              <div className="editor-sources-head">
                <b>{t('edit.sources')}</b>
                <span className="count">{sources.length}</span>
              </div>
              {sources.length > 8 && (
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t('edit.sources_filter')}
                  aria-label={t('edit.sources_filter')}
                />
              )}
              <p className="editor-note">{t('edit.sources_hint')}</p>
              <ul>
                {shownSources.map((s) => {
                  const seg = segmentText.get(s.segment_id);
                  const on = open === s.segment_id;
                  return (
                    <li key={s.segment_id}>
                      <button
                        type="button"
                        className="pick"
                        disabled={saving}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => cite(s.n)}
                        title={t('edit.tool_cite')}
                      >
                        <span className="cite">{s.n}</span>
                        <span className="what">
                          {s.label}
                          {(severalDocuments || !s.current) && (
                            <small>
                              {severalDocuments ? s.document_title : ''}
                              {!s.current ? `${severalDocuments ? ' · ' : ''}${t('edit.source_old')}` : ''}
                            </small>
                          )}
                        </span>
                      </button>
                      {seg && (
                        <button
                          type="button"
                          className="unfold"
                          aria-expanded={on}
                          aria-label={s.label}
                          onClick={() => setOpen(on ? null : s.segment_id)}
                        >
                          <Chevron size={13} />
                        </button>
                      )}
                      {on && seg && <SegText text={seg.text} label={seg.label} id={seg.id} />}
                    </li>
                  );
                })}
                {shownSources.length === 0 && <li className="none">{t('edit.sources_none')}</li>}
              </ul>
            </aside>
          </div>

          <footer className="editor-foot">
            {source.needs_check && (
              <label className="editor-check">
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                <span>{t('edit.checked')}</span>
              </label>
            )}
            {askedForNote && (
              <p id="edit-note-missing" className="editor-warn" role="status">
                <Alert size={14} /> {t('edit.summary_missing')}
              </p>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <label className="editor-summary">
              <span>{t('edit.summary')}</span>
              <input
                type="text"
                readOnly={saving}
                value={note}
                maxLength={200}
                onChange={(e) => {
                  setNote(e.target.value);
                  setAskedForNote(false);
                }}
                placeholder={t('edit.summary_placeholder')}
                aria-describedby={askedForNote ? 'edit-note-missing' : undefined}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) void save();
                }}
              />
            </label>
            <div className="editor-actions">
              <span className="editor-count">
                {t('edit.count', { lines: lines.toLocaleString(), chars: body.length.toLocaleString() })}
                {kept === 'failed' ? (
                  <span className="editor-kept warn"> · {t('edit.draft.failed')}</span>
                ) : kept && !recovery ? (
                  <span className="editor-kept"> · {t('edit.draft.kept')}</span>
                ) : null}
              </span>
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => {
                  if (!dirty || window.confirm(t('edit.leave'))) leave();
                }}
              >
                {t('edit.cancel')}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={saving || !!conflict || unknown.length > 0}
                onClick={() => void save()}
                title={t('edit.save_hint')}
              >
                {saving ? t('edit.saving') : t('edit.save')}
              </button>
            </div>
          </footer>
        </>
      )}
    </div>
  );
}

function Blocked({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="page page-narrow">
      <Empty alert title={text} action={children} />
    </div>
  );
}

/** What another save changed, line by line, with unchanged stretches folded. */
function Changes({ before, after }: { before: string; after: string }) {
  // Both end in a line break, so that a last line with text added after it does not read as changed.
  const parts = useMemo(() => diffLines(`${before}\n`, `${after}\n`), [before, after]);
  return (
    <div className="diff-doc editor-diff">
      {parts.map((p, i) =>
        p.added || p.removed ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line comparison, in order; they hold no state
          <div key={i} className={`diff-line ${p.added ? 'add' : 'del'}`}>
            {p.value.replace(/\n$/, '')}
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line comparison, in order; they hold no state
          <div key={i} className="diff-line same">
            {p.value.length > 240
              ? `${p.value.slice(0, 100).trimEnd()}\n  ⋯\n${p.value.slice(-100).trimStart()}`
              : p.value.replace(/\n$/, '')}
          </div>
        ),
      )}
    </div>
  );
}
