import type { Money } from '@jaa/contracts';
import { PAY_BASES, PAY_COMPONENTS, PAY_PERIODS } from '@jaa/contracts/enums';

/** Same ceiling as the contracts schema (`MAX_MONEY_AMOUNT`). */
const MAX_AMOUNT = 1_000_000_000_000;

export const MONEY_ISSUES = [
  'not_an_object',
  'invalid_type',
  'invalid_amount',
  'invalid_range',
  'invalid_currency',
  'invalid_period',
  'invalid_basis',
  'invalid_component',
  'unknown_key',
] as const;
export type MoneyIssue = (typeof MONEY_ISSUES)[number];

export type MoneyValidation = { ok: true; money: Money } | { ok: false; issues: MoneyIssue[] };

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_AMOUNT;
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

const AMOUNT_KEYS = new Set(['type', 'amount', 'currency', 'period', 'basis', 'component']);
const RANGE_KEYS = new Set(['type', 'min', 'max', 'currency', 'period', 'basis', 'component']);

/**
 * Checks a value against the `Money` contract without Zod (the extension validates forms with it):
 * an amount or an ordered range of non-negative numbers in major units, an upper-case three-letter
 * currency, and a stated period, basis (gross/net) and component (base/total). Nothing is defaulted.
 */
export function validateMoney(input: unknown): MoneyValidation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, issues: ['not_an_object'] };
  }
  const value = input as Record<string, unknown>;
  const issues: MoneyIssue[] = [];
  const { type, currency, period, basis, component } = value;

  if (type === 'amount') {
    if (!isAmount(value.amount)) issues.push('invalid_amount');
    if (Object.keys(value).some((key) => !AMOUNT_KEYS.has(key))) issues.push('unknown_key');
  } else if (type === 'range') {
    if (!isAmount(value.min) || !isAmount(value.max)) issues.push('invalid_amount');
    else if (value.min > value.max) issues.push('invalid_range');
    if (Object.keys(value).some((key) => !RANGE_KEYS.has(key))) issues.push('unknown_key');
  } else {
    issues.push('invalid_type');
  }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) issues.push('invalid_currency');
  if (!isOneOf(PAY_PERIODS, period)) issues.push('invalid_period');
  if (!isOneOf(PAY_BASES, basis)) issues.push('invalid_basis');
  if (!isOneOf(PAY_COMPONENTS, component)) issues.push('invalid_component');

  return issues.length === 0 ? { ok: true, money: input as Money } : { ok: false, issues };
}
