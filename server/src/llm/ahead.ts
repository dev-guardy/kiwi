/**
 * Reading ahead what several calls begin with.
 *
 * Writing a page and checking it send the same passages again and again, and the passages are most of what each call
 * sends (compile/prompts.ts, sourcesFirst). A hosted model charges a fraction for what it has just read, but not for
 * every beginning two prompts have in common: models that attend to part of a long text at a time (DeepSeek V4 is one)
 * keep what they read as whole units, one at the end of each request, and a later prompt finds a unit only when it
 * begins with all of it. Two prompts of the same passages and different questions therefore share nothing: of 3,269
 * checks sent seconds after another over the same passages, one in five found anything kept.
 *
 * Sent by itself first, with one token of reply, the shared part ends where a unit ends, and every call after it finds
 * it: measured on five providers of one model, none to all of the shared part. The calls no longer have to wait for one
 * of them to finish either.
 *
 * What a provider does with it is learned from what it reports (`cached_tokens`), and reading ahead stops for a while
 * where it does not help. A server of one's own (vLLM) keeps every beginning block by block and needs none of this.
 */
import { sha256 } from '../util/ids.ts';
import { estimateTokens } from '../util/text.ts';

/** What a call says of the part of its message that other calls begin with too. */
export interface Ahead {
  /** The beginning of the user message, to the letter. Empty: only the system prompt is shared. */
  opening: string;
  /** Calls that will begin so and ask for the same form of reply, this one included. */
  calls: number;
  /** Calls that will begin so and ask for the other form (JSON where this one is plain text, or the reverse). */
  otherForm?: number;
}

/** Shorter beginnings are not kept by any provider, or save less than the call that reads them. */
export const AHEAD_MIN_TOKENS = 1024;
/** How long a beginning is taken to be kept after its last use. Providers keep one for five minutes or longer. */
export const KEPT_MS = 4 * 60_000;
/** Reading ahead stops after this many calls in a row that found nothing kept, and is tried again after a while. */
export const MISSES_TO_STOP = 6;
export const STOPPED_MS = 30 * 60_000;
/** A provider drops what it kept now and then: once is not yet a habit of keeping the two forms of reply apart. */
export const ACROSS_TO_PART = 2;
/** Beginnings remembered at once. */
const REMEMBERED = 500;

type Form = 'json' | 'text';
interface Beginning {
  /** When it was last sent by itself or used, by the form of reply asked for. */
  read: Partial<Record<Form, { at: number; done: Promise<unknown> }>>;
  /** When a call last began so without its having been read ahead. */
  seen: number;
  /** The forms of reply in which a call found it kept. */
  found: Set<Form>;
}

/** What one model at one address has been found to do. */
interface Learned {
  misses: number;
  /** Calls in a row that did not find what one of the other form had found. */
  across: number;
  helped: boolean;
  stoppedUntil: number;
  /** Until when prompts of the two forms of reply are taken to be kept apart (DeepInfra does so). */
  apartUntil: number;
}

/** A place in what was sent: what `after` needs to tell whether a call found its beginning kept. */
export interface Placed {
  model: string;
  tokens: number;
  form: Form;
  /** The form the beginning was read ahead in, where it was. */
  readAs?: Form;
  /** The forms a call has found it kept in. */
  found?: Set<Form>;
}

const keyOf = (model: string, system: string, opening: string): string => sha256(`${model}\n${system}\n${opening}`);

export class ReadAhead {
  private readonly beginnings = new Map<string, Beginning>();
  private readonly learned = new Map<string, Learned>();
  constructor(private readonly now: () => number = Date.now) {}

  private of(model: string): Learned {
    const known = this.learned.get(model);
    if (known) return known;
    const l: Learned = { misses: 0, across: 0, helped: false, stoppedUntil: 0, apartUntil: 0 };
    this.learned.set(model, l);
    return l;
  }

  /**
   * Before a call: has its beginning read ahead where that pays, and waits for it. `send` sends the beginning by
   * itself; a failure of it is nobody's concern here, since the call that follows meets the same server.
   */
  async before(
    model: string,
    system: string,
    json: boolean,
    ahead: Ahead | undefined,
    send: () => Promise<unknown>,
  ): Promise<Placed | undefined> {
    const tokens = estimateTokens(`${system}${ahead?.opening ?? ''}`);
    if (tokens < AHEAD_MIN_TOKENS) return undefined;
    const form: Form = json ? 'json' : 'text';
    const other: Form = json ? 'text' : 'json';
    const now = this.now();
    const known = this.of(model);
    const b = this.beginning(keyOf(model, system, ahead?.opening ?? ''));
    const fresh = (f: Form) => {
      const r = b.read[f];
      return r && now - r.at <= KEPT_MS ? r : undefined;
    };
    const apart = now < known.apartUntil;
    const kept = fresh(form) ? form : !apart && fresh(other) ? other : undefined;
    if (kept) {
      const r = fresh(kept)!;
      r.at = now;
      await r.done;
      return { model, tokens, form, readAs: kept, found: b.found };
    }
    // Two calls or more make up for the one that reads ahead. Where nobody counted them, a beginning seen a moment ago is one that keeps coming.
    const calls = ahead ? ahead.calls + (apart ? 0 : (ahead.otherForm ?? 0)) : now - b.seen <= KEPT_MS ? 2 : 1;
    b.seen = now;
    if (calls < 2 || now < known.stoppedUntil) return { model, tokens, form };
    const done = send().catch(() => undefined);
    b.read[form] = { at: now, done };
    await done;
    return { model, tokens, form, readAs: form, found: b.found };
  }

  /** After a call: whether it found its beginning kept, by what the provider says it did not read again. */
  after(p: Placed | undefined, cachedTokens: number): void {
    if (!p?.readAs) return;
    const l = this.of(p.model);
    const across = p.readAs !== p.form;
    // Half of it: providers count in blocks, and the estimate of its length is one.
    if (cachedTokens >= p.tokens / 2) {
      l.misses = 0;
      if (across) l.across = 0;
      l.helped = true;
      p.found?.add(p.form);
      return;
    }
    // Kept for the one form of reply and not for the other, more than once: the two are read ahead each for itself.
    if (across && p.found?.has(p.readAs)) {
      if (++l.across < ACROSS_TO_PART) return;
      l.across = 0;
      l.apartUntil = this.now() + STOPPED_MS;
      return;
    }
    if (++l.misses < MISSES_TO_STOP) return;
    l.misses = 0;
    l.stoppedUntil = this.now() + STOPPED_MS;
  }

  /** Whether this model's server has been found to keep what it reads ahead. */
  helps(model: string): boolean {
    const l = this.learned.get(model);
    return !!l?.helped && this.now() >= l.stoppedUntil;
  }

  /** Whether a call that begins so would find it kept: it was read a moment ago, by a server that keeps it for this form of reply. */
  keeps(model: string, system: string, opening: string, json: boolean): boolean {
    if (!this.helps(model)) return false;
    const read = this.beginnings.get(keyOf(model, system, opening))?.read;
    const now = this.now();
    const fresh = (f: Form) => !!read?.[f] && now - read[f].at <= KEPT_MS;
    return fresh(json ? 'json' : 'text') || (now >= this.of(model).apartUntil && fresh(json ? 'text' : 'json'));
  }

  private beginning(key: string): Beginning {
    const b = this.beginnings.get(key) ?? { read: {}, seen: Number.NEGATIVE_INFINITY, found: new Set<Form>() };
    // The one used last is kept longest.
    this.beginnings.delete(key);
    this.beginnings.set(key, b);
    if (this.beginnings.size > REMEMBERED) this.beginnings.delete(this.beginnings.keys().next().value!);
    return b;
  }

  /** Tests only. */
  forget(): void {
    this.beginnings.clear();
    this.learned.clear();
  }
}

/**
 * What a router is told so that calls that begin alike reach the same upstream, where what they share is kept
 * (OpenRouter's `session_id`): a name made of the beginning itself, which says nothing of it.
 */
export const sessionOf = (model: string, system: string, opening: string): string =>
  keyOf(model, system, opening).slice(0, 32);
