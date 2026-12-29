/**
 * The files of an archive as they are taken in (ingest/upload.ts), when some of them are one document between them:
 * notes with their pictures and papers in several files, by the rules of ingest/pack.ts, and the export of a messenger,
 * which has a file for every day of every channel.
 */
import { config } from '../config.ts';
import { type Member, safeName } from '../parse/archive.ts';
import { decodeText } from '../parse/encoding.ts';
import { detectFormat } from '../parse/index.ts';
import { sniffedMime } from '../parse/registry.ts';
import { filled, packed, type Reads, type Whole } from './pack.ts';

/** Messages of a channel in one source, at the least, before the next month begins another. */
const CHANNEL_FILLED = 500;

const textOf = (data: Uint8Array) => decodeText(data).replace(/^\uFEFF/, '');
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

const isPicture = (data: Uint8Array, name: string): boolean => {
  try {
    return detectFormat(data, name) === 'image';
  } catch {
    return false;
  }
};

/** How files in hand are read for what belongs together; `data` may be read only when it is asked for (ingest/watch.ts). */
export const readsOf = <T extends { name: string; data: Uint8Array }>(): Reads<T> => ({
  textOf: (f) => textOf(f.data),
  isPicture: (f) => isPicture(f.data, f.name),
  most: config.parse.maxFileBytes,
});

/** The bytes of a file with what belongs into it. */
export const wholeBytes = <T extends { data: Uint8Array }>(whole: Whole<T>): Uint8Array =>
  bytesOf(
    filled(
      whole.text,
      whole.pictures.map(
        (p) => `data:${sniffedMime(p.data, 'image')};base64,${Buffer.from(p.data).toString('base64')}`,
      ),
    ),
  );

/** What a phone calls every conversation it hands out; whose it was is in the name of the archive. */
const NAMELESS = /(?:^|(?<=\/))_chat\.txt$/;

/** The files of a pack, with what belongs into another file in it. Their order is kept. */
export function together(given: readonly Member[], archive: string): Member[] {
  const called = `${safeName(archive).replace(/\.\w+$/, '')}.txt`;
  const files = given.map((m) =>
    NAMELESS.test(m.path) ? { ...m, name: called, path: m.path.replace(NAMELESS, called) } : m,
  );
  if (files.length < 2) return files;
  const members = channelsOf(files).map((m) => ({ ...m, size: m.data.byteLength }));
  return packed(members, readsOf<(typeof members)[number]>()).map(({ file: { size: _, ...file }, whole }) =>
    whole ? { ...file, data: wholeBytes(whole) } : file,
  );
}

/* ───────────────────────── the channels of a messenger ───────────────────────── */

type Fields = { [name: string]: unknown };
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const listIn = (m: Member | undefined): Fields[] => {
  if (!m) return [];
  try {
    const v = JSON.parse(textOf(m.data)) as unknown;
    return Array.isArray(v) ? v.filter(isFields) : [];
  } catch {
    return [];
  }
};
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Slack's export: who there is (users.json), which channels (channels.json), and for each channel a folder with a file
 * for each day, in which people are numbers. A channel is one source, a new one begun with the month after it is
 * filled, so that an export taken later says the same of what was, and more.
 */
function channelsOf(files: readonly Member[]): Member[] {
  const users = files.find((m) => m.name === 'users.json');
  const root = users ? folderOf(users.path) : '';
  const listed = ['channels.json', 'groups.json', 'dms.json', 'mpims.json'].flatMap((name) => {
    const m = files.find((x) => x.path === root + name);
    return m ? [m] : [];
  });
  if (!users || !listed.length) return [...files];
  const DAY = /^([^/]+)\/(\d{4}-\d{2})-\d{2}\.json$/;
  const days = files.flatMap((m) => {
    const at = m.path.startsWith(root) ? DAY.exec(m.path.slice(root.length)) : null;
    return at ? [{ m, channel: at[1]!, month: at[2]!, path: m.path }] : [];
  });
  if (!days.length) return [...files];

  const names = new Map<string, string>();
  for (const u of listIn(users)) {
    const profile = isFields(u.profile) ? u.profile : {};
    names.set(
      str(u.id),
      str(profile.real_name) || str(u.real_name) || str(profile.display_name) || str(u.name) || str(u.id),
    );
  }
  const channels = listed.flatMap(listIn);
  const said = (text: string) =>
    text
      .replace(/<@([A-Z\d]+)(?:\|([^>]*))?>/g, (_m, id: string, name?: string) => `@${names.get(id) ?? name ?? id}`)
      .replace(/<#[A-Z\d]+\|([^>]+)>/g, '#$1')
      .replace(/<!(\w+)[^>]*>/g, '@$1')
      .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, (_m, to: string, shown: string) =>
        to.includes(shown) ? shown : `${shown} (${to})`,
      )
      .replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  const out: Member[] = [];
  for (const channel of new Set(days.map((d) => d.channel))) {
    const about = channels.find((c) => str(c.name) === channel || str(c.id) === channel);
    // A talk between people is called by them.
    const between = Array.isArray(about?.members) && !str(about?.name);
    const title = between
      ? (about!.members as unknown[]).map((id) => names.get(str(id)) ?? str(id)).join(', ')
      : `#${channel}`;
    const told = (key: string) => (isFields(about?.[key]) ? str((about![key] as Fields).value) : '');
    const purpose = said(told('purpose') || told('topic'));
    type Kept = { ts: string; date: number; from: string; text: string; reply?: true };
    const months = new Map<string, Kept[]>();
    for (const d of days.filter((x) => x.channel === channel).sort((a, b) => (a.path < b.path ? -1 : 1))) {
      for (const r of listIn(d.m)) {
        const ts = str(r.ts);
        // Who came, who left and what was renamed is not what was said.
        if (
          !ts ||
          (r.subtype && !['bot_message', 'file_share', 'me_message', 'thread_broadcast'].includes(str(r.subtype)))
        )
          continue;
        const profile = isFields(r.user_profile) ? r.user_profile : {};
        const attached = (Array.isArray(r.files) ? r.files : [])
          .filter(isFields)
          .map((f) => str(f.title) || str(f.name))
          .filter(Boolean);
        const text = [said(str(r.text)), ...attached.map((a) => `[${a}]`)].filter(Boolean).join('\n');
        if (!text) continue;
        const thread = str(r.thread_ts);
        const kept: Kept = {
          ts: thread || ts,
          date: Number(ts),
          from: names.get(str(r.user)) || str(profile.real_name) || str(r.username) || str(r.user) || channel,
          text,
          ...(thread && thread !== ts ? { reply: true as const } : {}),
        };
        const month = months.get(d.month);
        if (month) month.push(kept);
        else months.set(d.month, [kept]);
      }
    }
    let filling: { from: string; messages: Kept[] } | undefined;
    const close = () => {
      if (!filling) return;
      // An answer stands under what it answers, which may have been said days before.
      const ordered = [...filling.messages].sort((a, b) => Number(a.ts) - Number(b.ts) || a.date - b.date);
      const name = safeName(`${channel} ${filling.from}~.json`);
      out.push({
        name,
        path: `${root}${name}`,
        data: bytesOf(
          `${JSON.stringify(
            { channel: title, ...(purpose ? { purpose } : {}), messages: ordered.map(({ ts: _, ...m }) => m) },
            null,
            1,
          )}\n`,
        ),
      });
      filling = undefined;
    };
    for (const [month, messages] of months) {
      filling ??= { from: month, messages: [] };
      filling.messages.push(...messages);
      if (filling.messages.length >= CHANNEL_FILLED) close();
    }
    close();
  }
  const ofExport = new Set<Member>([...days.map((d) => d.m), users, ...listed]);
  const rest = files.filter((m) => !ofExport.has(m) && !(folderOf(m.path) === root && /^[a-z_]+\.json$/.test(m.name)));
  return [...out, ...rest];
}
