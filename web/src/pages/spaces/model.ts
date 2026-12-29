/** What the server says of a person's spaces and takes for them (server: api/spaces.ts), for the pages that show them. */
import { del, type Extraction, patch, post, put } from '../../api';

export type SpaceRole = 'owner' | 'editor' | 'reader';
/** The roles, as they are offered: from the least a member may do to the most. */
export const ROLES: readonly SpaceRole[] = ['reader', 'editor', 'owner'];

export type FileState = 'waiting' | 'reading' | 'ready' | 'partly' | 'failed';

export interface SpaceCount {
  files: number;
  /** Files a later one took the place of, which the space still holds. */
  earlier: number;
  waiting: number;
  reading: number;
  ready: number;
  partly: number;
  failed: number;
  writing: number;
  bytes: number;
  changed_at: string | null;
}

export interface Space {
  id: string;
  name: string;
  description: string;
  role: SpaceRole;
  /** Not a member: an administrator who reads everything. */
  as_admin?: true;
  created_at: string;
  removed_at: string | null;
}

export interface SpaceFile {
  version_id: string;
  document_id: string | null;
  title: string;
  filename: string;
  format: string | null;
  bytes: number;
  added_at: string;
  added_by: string | null;
  folder_id: string | null;
  state: FileState;
  reason: string | null;
  extraction: Extraction | null;
  /** Its pages are still being written. */
  writing: boolean;
  pages: number;
  article_id: string | null;
  /** Files of the same source that are not in force: earlier editions, or the same text in another format. */
  earlier: { version_id: string; filename: string; format: string | null; bytes: number; added_at: string }[];
}

export interface Person {
  principal: string;
  type: 'user' | 'group';
  name: string;
  login?: string;
  /** How many people a group brings in. */
  people?: number;
}
export interface Member extends Person {
  role: SpaceRole;
}

export interface SpaceList {
  /** `fresh`: files others added, ready to use, since this person last looked. */
  spaces: Array<Space & { count: SpaceCount; fresh?: number; members: number }>;
  removed: Space[];
  may_make: boolean;
  files_most: number;
  trash_days: number;
  admins_read: boolean;
}

export interface SpaceView {
  space: Space & { count: SpaceCount };
  files: SpaceFile[];
  members: Member[];
  files_most: number;
  admins_read: boolean;
}

const of = (id: string) => `/api/spaces/${encodeURIComponent(id)}`;

export const makeSpace = (name: string, description: string) =>
  post<{ space: Space }>('/api/spaces', { name, description });
export const changeSpace = (id: string, change: { name?: string; description?: string }) =>
  patch<{ space: Space }>(of(id), change);
export const removeSpace = (id: string) => del<{ days: number }>(of(id));
export const restoreSpace = (id: string) => post<{ space: Space }>(`${of(id)}/restore`);
export const endSpace = (id: string) => post<{ ok: true }>(`${of(id)}/end`);
export const setMember = (id: string, principal: string, role: SpaceRole) =>
  put<{ members: Member[] }>(`${of(id)}/members`, { principal, role });
export const dropMember = (id: string, principal: string) =>
  del<{ ok: true }>(`${of(id)}/members/${encodeURIComponent(principal)}`);
export const peopleRead = (q: string) => `/api/spaces/people?q=${encodeURIComponent(q)}`;

/** Read, whole or in part: what it says is found and answered from. */
export const usable = (f: Pick<SpaceFile, 'state'>) => f.state === 'ready' || f.state === 'partly';
/** Still on its way there. */
export const underWay = (f: Pick<SpaceFile, 'state'>) => f.state === 'waiting' || f.state === 'reading';
