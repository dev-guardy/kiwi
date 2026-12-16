import { Fragment, useMemo, useState } from 'react';
import { patch, post } from '../api';
import { Check, Chevron, Globe, Lock, Plus, User, Users } from '../components/icons';
import { Badge } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import { fmtNum } from '../util';
import { type AccessResult, type AdminCollection, errorText, type Reader } from './api';
import { nameOf, rememberReaders } from './people';
import { modeOf, ReadersPicker } from './ReadersPicker';
import {
  Dialog,
  Empty,
  FormError,
  LevelField,
  LoadError,
  SectionHead,
  SkeletonRows,
  TextField,
  useLoad,
  useNotify,
} from './ui';
import { WebSources } from './WebSources';

const sameReaders = (a: string[], b: string[]) =>
  [...new Set(a)].sort().join('\n') === [...new Set(b)].sort().join('\n');

function ReaderChip({ r }: { r: Reader }) {
  const t = useT();
  const icon = r.kind === 'all' ? <Globe size={12} /> : r.kind === 'group' ? <Users size={12} /> : <User size={12} />;
  const detail =
    r.kind === 'group' && !r.missing
      ? t.n('admin.readers.chip.group', r.members ?? 0)
      : r.kind === 'user' && !r.missing
        ? t(r.disabled ? 'admin.readers.chip.userDisabled' : 'admin.readers.chip.user', { login: r.login ?? '' })
        : undefined;
  return (
    <Badge tone={r.missing || r.disabled ? 'warn' : r.kind === 'all' ? 'ok' : null} title={detail}>
      {icon}
      {r.label}
    </Badge>
  );
}

/** Reader names in a sentence, with the clearance they need when there is one. A name is known from the collection's own readers or from having been picked here. */
function names(t: Translate, principals: string[], level: number): string {
  const one = (p: string) => {
    const name = nameOf(p);
    if (p.startsWith('group:')) return name ? t('admin.readers.groupNamed', { name }) : t('admin.readers.deletedGroup');
    return name ?? t('admin.readers.deletedUser');
  };
  const readers =
    modeOf(principals) === 'all'
      ? t('admin.readers.all')
      : modeOf(principals) === 'members'
        ? t('admin.readers.members')
        : principals.map(one).join(', ');
  return level > 0 ? t('admin.col.readersLevel', { readers, level }) : readers;
}

/** Create a collection, or edit one. Changing who may read an existing one asks first and reports what was touched. */
function CollectionDialog({
  collection,
  guestAccess,
  onClose,
  onSaved,
}: {
  collection: AdminCollection | null;
  guestAccess: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  const [name, setName] = useState(collection?.name ?? '');
  const [description, setDescription] = useState(collection?.description ?? '');
  const [principals, setPrincipals] = useState<string[]>(collection?.principals ?? ['members']);
  const [level, setLevel] = useState(collection?.level ?? 0);
  const [step, setStep] = useState<'edit' | 'confirm' | 'done'>('edit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);
  const [result, setResult] = useState<AccessResult | null>(null);

  const nameError = !name.trim() ? t('admin.col.error.name') : '';
  const readersError = principals.length === 0 ? t('admin.col.error.readers') : '';
  const accessChanged = !!collection && (level !== collection.level || !sameReaders(principals, collection.principals));
  const dirty =
    !collection || accessChanged || name.trim() !== collection.name || description.trim() !== collection.description;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      if (!collection) {
        await post('/api/admin/collections', { name: name.trim(), description: description.trim(), principals, level });
        notify(t('admin.col.created', { name: name.trim() }));
        onSaved();
        onClose();
        return;
      }
      const body: Record<string, unknown> = {};
      if (name.trim() !== collection.name) body.name = name.trim();
      if (description.trim() !== collection.description) body.description = description.trim();
      if (accessChanged) Object.assign(body, { principals, level });
      const r = await patch<{ access: AccessResult | null }>(`/api/admin/collections/${collection.id}`, body);
      onSaved();
      if (r.access) {
        setResult(r.access);
        setStep('done');
      } else {
        notify(t('admin.saved'));
        onClose();
      }
    } catch (e) {
      // Back to the form with everything as it was typed, and the reason on top.
      setError(errorText(e));
      setStep('edit');
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (step === 'done') return onClose();
    if (step === 'confirm') return void save();
    setTried(true);
    if (nameError || readersError) return;
    if (accessChanged) {
      setError('');
      setStep('confirm');
    } else void save();
  };

  if (step === 'done' && collection && result) {
    return (
      <Dialog
        title={t('admin.col.done.title')}
        onClose={onClose}
        onSubmit={onClose}
        step={step}
        footer={
          <button type="submit" className="btn primary" data-autofocus>
            {t('common.ok')}
          </button>
        }
      >
        <div className="adm-confirm">
          <p className="adm-done">
            <span className="adm-done-mark">
              <Check size={16} />
            </span>
            <span>
              <Rich
                text={t(level > 0 ? 'admin.col.done.readersLevel' : 'admin.col.done.readers')}
                vars={{ name: name.trim(), readers: names(t, principals, 0), level }}
                parts={{ b: (s) => <b>{s}</b> }}
              />
            </span>
          </p>
          <dl className="adm-result">
            <div>
              <dt>{t('admin.col.done.documents')}</dt>
              <dd>
                {fmtNum(result.documents)}
                {t('unit.documents')}
              </dd>
            </div>
            <div>
              <dt>{t('admin.col.done.pages')}</dt>
              <dd>
                {fmtNum(result.articles)}
                {t('unit.pages')}
              </dd>
            </div>
            <div>
              <dt>{t('admin.col.done.topics')}</dt>
              <dd>
                {fmtNum(result.topics)}
                {t('unit.items')}
              </dd>
            </div>
          </dl>
          <p className="adm-hint">{t('admin.col.done.hint')}</p>
        </div>
      </Dialog>
    );
  }

  if (step === 'confirm' && collection) {
    return (
      <Dialog
        title={t('admin.col.confirm.title')}
        onClose={() => setStep('edit')}
        onSubmit={submit}
        busy={busy}
        step={step}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setStep('edit')} disabled={busy} data-autofocus>
              {t('admin.col.confirm.back')}
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? t('admin.col.confirm.busy') : t('admin.col.confirm.action')}
            </button>
          </>
        }
      >
        <div className="adm-confirm">
          <p>
            <b>{t.n('admin.col.confirm.what', collection.documents)}</b>
          </p>
          <dl className="adm-change">
            <div>
              <dt>{t('admin.col.confirm.now')}</dt>
              <dd>{names(t, collection.principals, collection.level)}</dd>
            </div>
            <div>
              <dt>{t('admin.col.confirm.after')}</dt>
              <dd>{names(t, principals, level)}</dd>
            </div>
          </dl>
          <p>{t('admin.col.confirm.others')}</p>
          <p className="adm-hint">{t('admin.col.confirm.hint')}</p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={collection ? t('admin.col.editTitle') : t('admin.col.addTitle')}
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      wide
      step={step}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !dirty}>
            {busy
              ? t('common.saving')
              : collection
                ? accessChanged
                  ? t('admin.col.continue')
                  : t('common.save')
                : t('admin.col.create')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      <TextField
        label={t('admin.col.name')}
        value={name}
        onChange={setName}
        error={tried ? nameError : ''}
        maxLength={80}
        autoFocus
      />
      <TextField
        label={t('admin.col.description')}
        value={description}
        onChange={setDescription}
        maxLength={300}
        hint={t('admin.col.description.hint')}
      />
      <ReadersPicker
        value={principals}
        onChange={setPrincipals}
        guestAccess={guestAccess}
        error={tried ? readersError : ''}
      />
      <LevelField label={t('admin.col.level')} value={level} onChange={setLevel} hint={t('admin.col.level.hint')} />
      {collection && accessChanged && <p className="adm-hint">{t.n('admin.col.accessHint', collection.documents)}</p>}
    </Dialog>
  );
}

export function CollectionsTab() {
  const t = useT();
  const cols = useLoad<{ collections: AdminCollection[]; guest_access: boolean }>('/api/admin/collections');
  const [editing, setEditing] = useState<AdminCollection | 'new' | null>(null);
  // The collection whose web sources are open under its row (WebSources.tsx).
  const [web, setWeb] = useState<string | null>(null);
  // Who each reader is, kept for the dialog: it names readers it does not list.
  useMemo(() => {
    for (const c of cols.data?.collections ?? []) rememberReaders(c.readers);
  }, [cols.data]);

  const error = cols.error;
  const ready = !!cols.data;
  const reload = () => void cols.reload();

  return (
    <section aria-labelledby="adm-collections-title">
      <SectionHead
        id="adm-collections-title"
        title={t('admin.col.title')}
        count={cols.data?.collections.length}
        sub={t('admin.col.sub')}
        actions={
          <button type="button" className="btn primary" onClick={() => setEditing('new')} disabled={!ready}>
            <Plus size={15} /> {t('admin.col.add')}
          </button>
        }
      />
      {error && !ready ? (
        <LoadError text={error} onRetry={reload} />
      ) : !ready ? (
        <SkeletonRows rows={3} lead={false} />
      ) : cols.data!.collections.length === 0 ? (
        <Empty
          title={t('admin.col.empty')}
          action={
            <button type="button" className="btn primary" onClick={() => setEditing('new')}>
              {t('admin.col.add')}
            </button>
          }
        >
          {t('admin.col.empty.body')}
        </Empty>
      ) : (
        <ul className="list adm-list">
          {cols.data!.collections.map((c) => (
            <Fragment key={c.id}>
              <li className={`row adm-row${web === c.id ? ' open' : ''}`}>
                <div className="main">
                  <b>{c.name}</b>
                  <div className="meta">
                    {[t.n('admin.col.documents', c.documents), c.description].filter(Boolean).join(' · ')}
                  </div>
                  <div className="adm-chips">
                    <span className="adm-chips-label">{t('admin.readers.title')}</span>
                    {c.readers.map((r) => (
                      <ReaderChip key={r.principal} r={r} />
                    ))}
                    {c.level > 0 && <Badge>{t('admin.col.levelChip', { n: c.level })}</Badge>}
                    {!c.readable && (
                      <Badge className="adm-quiet" title={t('admin.col.unreadable.hint')}>
                        <Lock size={12} /> {t('admin.col.unreadable')}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="adm-row-actions">
                  <button
                    type="button"
                    className="btn small ghost adm-disclose"
                    onClick={() => setWeb(web === c.id ? null : c.id)}
                    aria-expanded={web === c.id}
                    aria-controls={`adm-web-${c.id}`}
                    aria-label={t('webIntake.openLabel', { name: c.name })}
                  >
                    {t('webIntake.open')}
                    <Chevron size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn small adm-row-btn"
                    onClick={() => setEditing(c)}
                    aria-label={t('admin.editNamed', { name: c.name })}
                  >
                    {t('common.edit')}
                  </button>
                </div>
              </li>
              {web === c.id && (
                <li className="web-panel" id={`adm-web-${c.id}`}>
                  <WebSources collection={c} />
                </li>
              )}
            </Fragment>
          ))}
        </ul>
      )}
      {editing && cols.data && (
        <CollectionDialog
          collection={editing === 'new' ? null : editing}
          guestAccess={cols.data.guest_access}
          onClose={() => setEditing(null)}
          onSaved={() => void cols.reload()}
        />
      )}
    </section>
  );
}
