import type { AnswerKey, AnswerRecord, AnswerScope } from '@jaa/contracts';
import { ANSWER_KEY_SCOPE, ANSWER_SCOPE_FIELDS } from '@jaa/contracts/enums';

import { canonicalCityKey } from '../location/gazetteer';
import { normalizeWhitespace } from '../text/whitespace';

type ScopeField = (typeof ANSWER_SCOPE_FIELDS)[number];

function canonicalField(field: ScopeField, value: string, scope: AnswerScope): string {
  const text = normalizeWhitespace(value);
  switch (field) {
    case 'country':
      return text.toUpperCase();
    case 'city':
      // "Bangalore" and "Bengaluru" are one scope.
      return canonicalCityKey(text, scope.country?.toUpperCase() ?? null);
    case 'skillId':
      return text.toLowerCase();
    case 'fingerprint':
      return text;
  }
}

/** The scope fields that mean something for `key`, canonicalised; everything else is dropped. */
export function normalizeScope(key: AnswerKey, scope: AnswerScope): AnswerScope {
  const allowed = [...ANSWER_KEY_SCOPE[key].required, ...ANSWER_KEY_SCOPE[key].optional];
  const out: AnswerScope = {};
  for (const field of ANSWER_SCOPE_FIELDS) {
    const value = scope[field];
    if (!allowed.includes(field) || value === undefined || normalizeWhitespace(value) === '') continue;
    out[field] = canonicalField(field, value, scope);
  }
  return out;
}

/**
 * The canonical text of a (key, scope): the input of the scope hash behind "one active record per
 * (user, key, scope)". Fields in a fixed order, e.g. `relocation|country=AE|city=dubai`; a key
 * without scope is just the key.
 */
export function canonicalScope(key: AnswerKey, scope: AnswerScope): string {
  const normal = normalizeScope(key, scope);
  const parts: string[] = [key];
  for (const field of ANSWER_SCOPE_FIELDS) {
    const value = normal[field];
    if (value !== undefined) parts.push(`${field}=${encodeURIComponent(value)}`);
  }
  return parts.join('|');
}

export function scopesEqual(key: AnswerKey, a: AnswerScope, b: AnswerScope): boolean {
  return canonicalScope(key, a) === canonicalScope(key, b);
}

/** Missing required scope fields for `key` (empty when the scope is complete). */
export function missingScopeFields(key: AnswerKey, scope: AnswerScope): ScopeField[] {
  const normal = normalizeScope(key, scope);
  return ANSWER_KEY_SCOPE[key].required.filter((field) => normal[field] === undefined);
}

/** The scope of a record as a general `AnswerScope` (the union's variants differ per key). */
export function scopeOf(record: AnswerRecord): AnswerScope {
  return record.scope;
}
