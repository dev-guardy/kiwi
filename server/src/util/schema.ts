/** Shapes a model's answer is read by. */
import { z } from 'zod';

/** A list whose items are kept when they read as `item` and left out when they do not: one malformed entry does not cost the rest. */
export const someOf = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((list) =>
      list.flatMap((x) => {
        const r = item.safeParse(x);
        return r.success ? [r.data as z.infer<T>] : [];
      }),
    );
