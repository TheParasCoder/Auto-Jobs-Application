import { type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { timestamp, uuid } from 'drizzle-orm/pg-core';

/** `id uuid primary key default gen_random_uuid()` */
export const pk = () => uuid('id').primaryKey().defaultRandom();

/** Every timestamp is `timestamptz`, read and written as a `Date`. */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const createdAt = () => timestamptz('created_at').notNull().defaultNow();

/**
 * Not maintained automatically: the database clock is never used for business time, so every UPDATE
 * sets `updatedAt` from the injected clock.
 */
export const updatedAt = () => timestamptz('updated_at').notNull().defaultNow();

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** `'a', 'b', 'c'` for a CHECK or a partial-index predicate. Values come from the contracts arrays only. */
export function literalList(values: readonly string[]): SQL {
  return sql.raw(values.map(quoteLiteral).join(', '));
}

/** `<column> in ('a', 'b')`: the CHECK that backs a text enum column. NULL passes, as in any CHECK. */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${literalList(values)})`;
}
