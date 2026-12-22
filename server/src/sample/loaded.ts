import type { Locale } from '../i18n/index.ts';
import { getSetting } from '../settings.ts';

/** The sample in this wiki (`settings`), if one was loaded and not cleared away (place.ts). */
export const LOADED = 'sample';
export interface Loaded {
  lang: Locale;
  documents: number;
  pages: number;
  /** By the database's clock: what is newer is not the sample's. */
  loaded_at: string;
}
export const loadedSample = (): Promise<Loaded | null> => getSetting<Loaded | null>(LOADED, null);
