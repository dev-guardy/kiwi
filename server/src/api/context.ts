/**
 * What every route finds on its context, and how a request is refused.
 *
 * The language of an answer is decided once per request (see i18n) and travels with the
 * context, so no route reads headers for it. A refusal is thrown as a key, not as a
 * sentence: the sentence is made where the reader's language is known.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { Viewer } from '../auth/acl.ts';
import {
  type Counted,
  defaultLocale,
  type Key,
  type Locale,
  localeOf,
  type Translate,
  translator,
  type Vars,
} from '../i18n/index.ts';

/**
 * `platform`: the request came with the service token, from the platform acting for its user (api/app.ts,
 * authenticate). What it hands in is recorded as having come that way.
 */
export type Env = { Variables: { viewer: Viewer; token: string; platform: boolean; locale: Locale; t: Translate } };
export type Ctx = Context<Env>;

/** An event stream cannot set headers from a browser, so the language may also come as `?lang=`. */
export const speak: MiddlewareHandler<Env> = async (c, next) => {
  const locale = localeOf(c.req.header('accept-language'), c.req.query('lang'));
  c.set('locale', locale);
  c.set('t', translator(locale));
  return next();
};

/** The request's translator; the deployment's when the request failed before it had one. */
export const tOf = (c: Context): Translate => (c as Ctx).get('t') ?? translator(defaultLocale());

type Status = 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503;

/**
 * A request refused for a reason its sender should read.
 *
 * `vars.label` names a field by its key ("field.login") and is translated with the
 * sentence; `vars.count` picks the plural form, and the key is then the stem of the pair. `extra` goes into the answer beside the
 * message, for what the client acts on rather than shows.
 */
export class Refuse extends Error {
  constructor(
    public readonly status: Status,
    public readonly key: Key | Counted,
    public readonly vars: Vars = {},
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(key);
  }
}

/** The sentence of a refusal in one language. */
export function worded(t: Translate, key: Key | Counted, vars: Vars = {}): string {
  const filled: Vars = typeof vars.label === 'string' && t.has(vars.label) ? { ...vars, label: t(vars.label) } : vars;
  return typeof vars.count === 'number' ? t.n(key, vars.count, filled) : t(key as Key, filled);
}

export const refused = (c: Context, e: Refuse) =>
  c.json({ error: worded(tOf(c), e.key, e.vars), ...e.extra }, e.status);

/** Refuse from where a `Response` is returned rather than thrown. */
export const refuse = (c: Context, status: Status, key: Key | Counted, vars?: Vars, extra?: Record<string, unknown>) =>
  refused(c, new Refuse(status, key, vars, extra));
