import type { z } from 'zod';
import { badRequest } from './errors';

/** Validerar indata strikt. Okända fält ger 400 i stället för att ignoreras. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw badRequest(r.error.issues[0]?.message ?? 'Ogiltig indata',
      r.error.issues.map((i) => ({ fält: i.path.join('.'), fel: i.message })));
  }
  return r.data;
}
