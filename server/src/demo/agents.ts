/**
 * The agents of the demo's "several" run (scripts/demo/agents.mts): beside the default agent, which
 * writes, looks for topics and reviews, two reviewers made from the examples, one looking hardest
 * for counter-evidence and one checking most carefully. Important changes the default agent writes
 * are then reviewed from another perspective before they publish (ai.publish.important 'self').
 *
 * Run in the demo's own database before `cli demo run`:  tsx src/demo/agents.ts
 */
import { resolve } from 'node:path';
import { presetFields, presetOf } from '../agents/profiles.ts';
import { allAgents, createAgent, defaultAgent, presetWords } from '../agents/store.ts';
import { migrate, sql } from '../db.ts';
import { assertDemoTarget } from './run.ts';

export const SEVERAL = ['counter', 'verifier'] as const;

/** Adds the reviewers that are not there yet; returns every agent's name. */
export async function addDemoAgents(): Promise<string[]> {
  assertDemoTarget();
  await migrate();
  await defaultAgent();
  const have = new Set((await allAgents()).map((a) => a.preset));
  for (const key of SEVERAL) {
    if (have.has(key)) continue;
    const words = presetWords(key, 'en');
    await createAgent(presetFields(presetOf(key)!, words.name, words.intro), {
      preset: key,
      by: { id: null, name: 'demo' },
    });
  }
  return (await allAgents()).map((a) => a.name);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    console.log(`agents: ${(await addDemoAgents()).join(', ')}`);
  } finally {
    await sql.end({ timeout: 2 });
  }
}
