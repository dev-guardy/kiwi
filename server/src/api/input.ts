/** What a request may hold, checked field by field; what is wrong is said with the field's own name. */
import type { Key } from '../i18n/index.ts';
import { type Ctx, Refuse } from './context.ts';

export async function readBody(c: Ctx): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
}

export function text(value: unknown, label: Key, min: number, max: number): string {
  if (typeof value !== 'string') throw new Refuse(400, 'validate.text', { label });
  const v = value.trim();
  // Control characters have no place in a name and make lists unreadable.
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new Refuse(400, 'validate.control', { label });
  if (v.length < min) throw new Refuse(400, min <= 1 ? 'validate.required' : 'validate.min', { label, min });
  if (v.length > max) throw new Refuse(400, 'validate.max', { label, max });
  return v;
}

/** A login: one word, as it is typed at the sign-in. */
export function loginOf(value: unknown): string {
  const login = text(value, 'field.login', 2, 64);
  if (/\s/.test(login)) throw new Refuse(400, 'admin.login.space');
  return login;
}

export function level(value: unknown, label: Key): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9)
    throw new Refuse(400, 'validate.level', { label });
  return value;
}

export function bool(value: unknown, label: Key): boolean {
  if (typeof value !== 'boolean') throw new Refuse(400, 'validate.bool', { label });
  return value;
}

/** The least a password may be long, but for the first administrator's (auth/first-admin.ts). */
export const PASSWORD_MIN = 8;

export function password(value: unknown, min = PASSWORD_MIN): string {
  if (typeof value !== 'string' || value.length < min) throw new Refuse(400, 'validate.password.min', { min });
  if (value.length > 200) throw new Refuse(400, 'validate.password.max');
  return value;
}

const ID = /^[\w-]{1,64}$/;

export function idList(value: unknown, label: Key, max = 500): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !ID.test(v)))
    throw new Refuse(400, 'validate.list', { label });
  if (value.length > max) throw new Refuse(400, 'validate.listMax', { label, max });
  return [...new Set(value as string[])];
}
