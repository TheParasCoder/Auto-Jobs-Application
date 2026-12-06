import type { FormQuestion } from '@jaa/contracts';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function canonical(value: unknown): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (typeof value === 'object') {
    const out: { [key: string]: Json } = {};
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = canonical(item);
    }
    return out;
  }
  return null;
}

/**
 * The canonical JSON text of a form's questions: object keys sorted, absent fields dropped,
 * question and option order kept (a reordered form is a changed form). The caller hashes it
 * (sha256) to get the revision of a form whose provider supplies none.
 */
export function formRevision(questions: readonly FormQuestion[]): string {
  return JSON.stringify(canonical(questions));
}
