import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export type Rhwp = typeof import('@rhwp/core');
let engine: Promise<Rhwp> | undefined;

/** The HWP engine is a WebAssembly module; load it once per process. */
export function loadRhwp(): Promise<Rhwp> {
  engine ??= (async () => {
    const entry = require.resolve('@rhwp/core');
    const mod = (await import('@rhwp/core')) as Rhwp;
    const wasm = await readFile(entry.replace(/rhwp\.js$/, 'rhwp_bg.wasm'));
    await mod.default({ module_or_path: wasm });
    return mod;
  })().catch((e) => {
    engine = undefined;
    throw e;
  });
  return engine;
}
