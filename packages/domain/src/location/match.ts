import type { LocationValue } from '@jaa/contracts';

import { containsWords, foldKey } from '../text/fold';
import { normalizeWhitespace } from '../text/whitespace';

import { countryName, isCountryCode } from './countries';
import { canonicalCityKey, citiesByKey } from './gazetteer';

/**
 * Whether two locations are the same place for matching purposes. With a country on both sides:
 * the countries must be equal, and so must the cities when both name one (a country-only value
 * matches any city in it). Cities compare case-insensitively and through gazetteer aliases
 * ("Bangalore" = "Bengaluru"). Values that could not be parsed fall back to case-insensitive
 * containment of the raw text.
 */
export function locationsMatch(a: LocationValue, b: LocationValue): boolean {
  if (a.country !== null && b.country !== null) {
    if (a.country !== b.country) return false;
    if (a.city !== null && b.city !== null) {
      return canonicalCityKey(a.city, a.country) === canonicalCityKey(b.city, b.country);
    }
    return true;
  }
  if (a.city !== null && b.city !== null) {
    const country = a.country ?? b.country;
    return canonicalCityKey(a.city, country) === canonicalCityKey(b.city, country);
  }
  const rawA = foldKey(a.raw);
  const rawB = foldKey(b.raw);
  if (rawA === '' || rawB === '') return false;
  if (containsWords(rawA, rawB) || containsWords(rawB, rawA)) return true;
  if (a.city !== null && containsWords(rawB, foldKey(a.city))) return true;
  if (b.city !== null && containsWords(rawA, foldKey(b.city))) return true;
  return false;
}

/** True when `location` matches at least one of `targets`. */
export function matchesAnyLocation(location: LocationValue, targets: readonly LocationValue[]): boolean {
  return targets.some((target) => locationsMatch(location, target));
}

/**
 * A `LocationValue` for a structured target (a preference or a relocation scope): the city is
 * replaced by its gazetteer name when the gazetteer knows it in that country.
 */
export function locationFromTarget(target: { city: string | null; country: string }): LocationValue {
  const cityText = target.city === null ? '' : normalizeWhitespace(target.city);
  if (cityText === '') {
    return { raw: countryName(target.country), city: null, region: null, country: target.country };
  }
  const entry = citiesByKey(foldKey(cityText)).find((c) => c.country === target.country);
  const city = entry?.name ?? cityText;
  return {
    raw: `${city}, ${countryName(target.country)}`,
    city,
    region: entry?.region ?? null,
    country: target.country,
  };
}

export interface FormatLocationOptions {
  /** Include the region between city and country. Default false. */
  region?: boolean;
}

/** "Dubai, United Arab Emirates"; falls back to the raw text when nothing was parsed. */
export function formatLocation(location: LocationValue, options: FormatLocationOptions = {}): string {
  const country =
    location.country === null
      ? null
      : isCountryCode(location.country)
        ? countryName(location.country)
        : location.country;
  const pieces: string[] = [];
  const push = (piece: string | null): void => {
    if (piece === null || piece === '') return;
    if (pieces.some((existing) => foldKey(existing) === foldKey(piece))) return;
    pieces.push(piece);
  };
  push(location.city);
  if (options.region === true || location.city === null) push(location.region);
  push(country);
  return pieces.length > 0 ? pieces.join(', ') : location.raw;
}
