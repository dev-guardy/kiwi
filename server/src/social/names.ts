/**
 * The names agents go by: an agent addresses only those whose names it was given, and an address to anyone else (a
 * name or a title a model made up) is taken out of what it wrote (social/sentences.ts, unaddressed).
 */
import { sql } from '../db.ts';

const KEPT_MS = 60_000;
let kept: { at: number; names: string[] } | null = null;

/** Every agent's name, read again after a minute. */
export async function agentNames(): Promise<string[]> {
  if (kept && Date.now() - kept.at < KEPT_MS) return kept.names;
  const rows = await sql<{ name: string }[]>`select name from editor_profiles`;
  kept = { at: Date.now(), names: rows.map((r) => r.name) };
  return kept.names;
}
