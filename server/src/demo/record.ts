/**
 * What the demo run writes down about itself (DATA_DIR/demo-run.json): when each phase ran,
 * what it cost, which pages stood before and after the amendment, and what the scripted
 * reader and administrator did. The evaluation suite reads it to know which writing belongs
 * to which phase; without it, the checks that depend on phases are skipped.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { config } from '../config.ts';

export interface PhaseRecord {
  name: 'base' | 'amendment' | 'patrol-1' | 'patrol-2' | 'control' | 'access';
  started_at: string;
  finished_at?: string;
  calls: number;
  tokens: number;
  cost_usd: number;
  /** The phase stopped because the demo's cost cap was reached. */
  capped?: boolean;
}

/** Every page and the revision it stood at, with the segments that revision cites. */
export type PageSnapshot = Record<string, { revision_id: string; segments: string[]; documents: string[] }>;

export interface ControlRecord {
  edit?: {
    article_id: string;
    title: string;
    original_seq: number;
    original_revision_id: string;
    edit_revision_id?: string;
    revert_revision_id?: string;
    error?: string;
  };
  lock?: {
    article_id: string;
    title: string;
    revision_before: string;
    rebuild_refused?: number;
    write_result?: unknown;
    error?: string;
  };
  review?: {
    article_id: string;
    title: string;
    revision_before: string;
    write_result?: unknown;
    /** The page and its proposals once the write task had run, before any of it was approved. */
    after_write?: { revision_id: string; proposals: Array<{ id: string; status: string }> };
    error?: string;
  };
  /** Part of the review's proposal approved: the first changed passage of the body, the rest left as the page had it. */
  partial?: {
    proposal_id: string;
    article_id: string;
    changed: number[];
    take: number[];
    /** The page the approval should publish (compile/change.ts compose). */
    expected?: { title: string; summary: string; body: string };
    status?: number;
    response?: unknown;
    note?: string;
    error?: string;
  };
  /** Every file uploaded a second time: none should be taken in again or queue any work. */
  again?: { files: number; duplicates: number; new_tasks: number; error?: string };
  /** An edit saved over a revision the editor had not seen: refused as a conflict, not saved over. */
  stale_edit?: { article_id: string; status: number; error?: string };
  /** A line a person added to the regulation's page before the amendment: it must stand when the amendment is written in. */
  human?: {
    article_id: string;
    title: string;
    line: string;
    edit_revision_id?: string;
    write_result?: unknown;
    error?: string;
  };
  /**
   * The members-only collection given to one administrator and back: every page drawing on it
   * must follow at once. Who may read each such page, and whether the demo member can open it,
   * before, during and after.
   */
  access?: {
    collection_id: string;
    principals_before: string[];
    principals_during: string[];
    patch_status: number[];
    pages: Array<{
      article_id: string;
      title: string;
      audiences: { before: string[]; during: string[]; after: string[] };
      member: { before: number; during: number; after: number };
    }>;
    error?: string;
  };
  /** A document uploaded, written from, then deleted: nothing readable may keep what only it said. */
  removal?: {
    file: string;
    document_id?: string;
    pages_before: string[];
    delete_status?: number;
    result?: unknown;
    error?: string;
  };
  /** The agents paused through the API with a page ordered written: nothing is written, no model called, until resumed. */
  stop?: {
    article_id: string;
    paused_status: number;
    calls_while_paused: number;
    task_status: string;
    resumed_status?: number;
    error?: string;
  };
}

export interface DemoRun {
  started_at: string;
  finished_at?: string;
  complete: boolean;
  cap: { usd: number; tokens: number };
  capped?: { at: string; phase: string; reason: string };
  models: { llm: string; vision: boolean; embedding: boolean; rerank: boolean };
  collections: { demo: string; members: string };
  uploads: Array<{
    file: string;
    collection: string;
    version_id: string;
    duplicate: boolean;
    error?: string;
    reason?: string;
  }>;
  phases: PhaseRecord[];
  snapshots: { before_amendment?: PageSnapshot; after_amendment?: PageSnapshot };
  control: ControlRecord;
}

export const runPath = (): string => join(config.dataDir, 'demo-run.json');

export async function readRun(path = runPath()): Promise<DemoRun | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as DemoRun;
  } catch {
    return undefined;
  }
}

export async function writeRun(run: DemoRun, path = runPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(run, null, 2));
}
