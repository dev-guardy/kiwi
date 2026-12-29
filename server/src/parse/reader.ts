/**
 * The process a file is read in (see isolate.ts). It reads one file, sends what it
 * read, and ends; the converters it starts are reported to the parent so they can be
 * stopped with it. It ends too if the parent goes away. Imported anywhere else (the
 * image's self-check loads every module), it does nothing.
 */
import { parseFile } from './index.ts';
import type { ReaderJob, ReaderMessage } from './isolate.ts';
import { onConverterSpawn } from './office.ts';
import { probePdf } from './probe.ts';
import { takeApart } from './recording.ts';
import { ParseFailure, UnsupportedFormat } from './types.ts';

const send = (m: ReaderMessage) => new Promise<void>((resolve) => process.send!(m, undefined, {}, () => resolve()));

if (process.send) {
  process.on('disconnect', () => process.exit(1));
  onConverterSpawn((pid, alive) => void send({ kind: 'process', pid, alive }));
  process.once('message', read);
}

async function read({ job, data, format, layout, transcript, limits }: ReaderJob) {
  try {
    const bytes = new Uint8Array(data);
    let parsed: unknown;
    if (job === 'probe') parsed = await probePdf(bytes);
    else if (job === 'cut') parsed = takeApart(bytes, limits!);
    else
      parsed = await parseFile(bytes, format, { ...(layout ? { layout } : {}), ...(transcript ? { transcript } : {}) });
    await send({ kind: 'done', parsed });
  } catch (e) {
    const err = e as Error;
    await send({
      kind: 'error',
      error: {
        type:
          e instanceof ParseFailure ? 'ParseFailure' : e instanceof UnsupportedFormat ? 'UnsupportedFormat' : 'Error',
        message: err?.message ?? String(e),
        status: e instanceof ParseFailure ? e.status : undefined,
        reason: e instanceof ParseFailure || e instanceof UnsupportedFormat ? e.reason : undefined,
      },
    });
  }
  process.disconnect();
}
