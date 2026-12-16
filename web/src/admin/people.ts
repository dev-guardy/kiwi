/**
 * People and groups, a page at a time.
 *
 * An organisation has thousands of accounts and hundreds of groups: the console never holds
 * them all. Every list of them is one page from the server, found by typing, and every
 * place that has to name somebody it is not showing (a reader of a collection, a group a
 * person is in) remembers the names it has been told.
 */
import { useState } from 'react';
import { typedSoFar, useSettled } from '../typing';
import type { AdminGroup, AdminUser, Reader } from './api';
import { useLoad } from './ui';

interface Paged {
  /** How many match in all, over every page. */
  total: number;
  /** Counted from 1. */
  page: number;
  size: number;
}

export type UserSort = 'name' | 'last_login';
export type Direction = 'asc' | 'desc';
/** The way each order usually runs: names from A, sign-ins from the latest. */
export const USER_ORDER: Record<UserSort, Direction> = { name: 'asc', last_login: 'desc' };

export interface UserPage extends Paged {
  users: AdminUser[];
  sort: UserSort;
  dir: Direction;
}
export interface GroupPage extends Paged {
  groups: AdminGroup[];
}
export interface Member {
  id: string;
  login: string;
  name: string;
  disabled: boolean;
}
export interface MemberPage extends Paged {
  members: Member[];
}

interface Want {
  q?: string;
  page?: number;
  size?: number;
}

/** Only what was asked for is written: two places asking for the same page ask in the same words, and share the answer. */
function query(want: Record<string, string | number | undefined>): string {
  const out = new URLSearchParams();
  for (const [name, value] of Object.entries(want))
    if (value !== undefined && value !== '' && !(name === 'page' && value === 1)) out.set(name, String(value));
  return out.size ? `?${out}` : '';
}

export const usersPath = (want: Want & { sort?: UserSort; dir?: Direction } = {}): string =>
  `/api/admin/users${query({ q: want.q, sort: want.sort, dir: want.dir, page: want.page, size: want.size })}`;
export const groupsPath = (want: Want = {}): string =>
  `/api/admin/groups${query({ q: want.q, page: want.page, size: want.size })}`;
export const membersPath = (groupId: string, want: Want = {}): string =>
  `/api/admin/groups/${groupId}/members${query({ q: want.q, page: want.page, size: want.size })}`;

/**
 * A box that finds as it is typed in: `typed` is what the box shows, `q` what is asked for
 * (a pause after the last keystroke, without the syllable still being put together).
 */
export function useFind(): { typed: string; setTyped: (text: string) => void; q: string; clear: () => void } {
  const [typed, setTyped] = useState('');
  const settled = useSettled(typedSoFar(typed));
  // Emptying the box is acted on at once: there is nothing more to wait for.
  const q = typed.trim() ? settled : '';
  return { typed, setTyped, q, clear: () => setTyped('') };
}

/** How many of a short list a picker shows before the rest has to be found by typing. */
export const PICK = 20;

/** The first groups by name, or the ones matching what was typed. */
export const useGroupChoices = (q: string) => useLoad<GroupPage>(groupsPath({ q, size: PICK }));
/** The first people by name, or the ones matching what was typed. */
export const useUserChoices = (q: string) => useLoad<UserPage>(usersPath({ q, size: PICK }));

// ───────── names ─────────

/** What each reader is called ("group:<id>", "user:<id>"), as far as this window has been told. */
const NAMES = new Map<string, string>();

export function remember(principal: string, name: string): void {
  NAMES.set(principal, name);
}
export const nameOf = (principal: string): string | undefined => NAMES.get(principal);

/** The readers of a collection as the server named them. */
export function rememberReaders(readers: Reader[]): void {
  for (const r of readers) if ((r.kind === 'group' || r.kind === 'user') && !r.missing) remember(r.principal, r.label);
}
