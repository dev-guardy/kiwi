/**
 * The time zone this installation's days turn over in: that of `TZ`, or of the machine. A container that is told
 * nothing runs on UTC, where a morning in Seoul is still yesterday: "today" is wrong in the calendar and in the
 * answers until nine. Such a one goes by the zone of an administrator's browser, the first to open it, and keeps it.
 */
import { getSetting, setSetting } from './settings.ts';
import { errorMessage, log } from './util/log.ts';

export const ZONE_KEY = 'time.zone';
const zoneNow = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
const UNSET = new Set(['UTC', 'Etc/UTC', 'GMT', 'Etc/GMT']);
/** Told by TZ, or by the machine's own clock. Asked before anything here changes it. */
const told = !!process.env.TZ || !UNSET.has(zoneNow());

export function isZone(name: string): boolean {
  try {
    return !!new Intl.DateTimeFormat('en', { timeZone: name });
  } catch {
    return false;
  }
}

/** Whether nobody has said yet where this installation stands. */
export const wantsZone = async (): Promise<boolean> => !told && !(await getSetting<string | null>(ZONE_KEY, null));

async function readZone(): Promise<void> {
  const zone = await getSetting<string | null>(ZONE_KEY, null);
  if (!zone || zone === process.env.TZ || !isZone(zone)) return;
  process.env.TZ = zone;
  log.info('time zone', { zone });
}
export async function keepZone(zone: string, by: string | null): Promise<void> {
  await setSetting(ZONE_KEY, zone, by);
  if (!told) await readZone();
}

const EVERY_MS = 60_000;
/** Go by the zone that is kept, now and once it is known. */
export async function followZone(): Promise<void> {
  if (told) return;
  await readZone();
  setInterval(
    () => void readZone().catch((e) => log.warn('time zone not read', { error: errorMessage(e) })),
    EVERY_MS,
  ).unref();
}
