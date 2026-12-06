import type { LocationValue } from '@jaa/contracts';

import { foldKey } from '../text/fold';
import { normalizeWhitespace, truncate } from '../text/whitespace';

import { countryCodeOfName, countryName, isCountryCode } from './countries';
import type { City } from './gazetteer';
import { citiesByKey, regionsByKey, usStateByCode } from './gazetteer';

const MAX_RAW = 300;
const MAX_PART = 120;

const WORK_MODE_WORDS =
  /(?<![\p{L}\p{N}])(?:(?:fully|100%)\s+)?(?:remote(?:ly)?|hybrid|on-?site|work(?:ing)?[\s-]from[\s-]home|wfh|in-office|telecommute|anywhere)(?![\p{L}\p{N}])/giu;
const NEGATED_REMOTE = /(?<![\p{L}\p{N}])(?:no|not|non)[\s-]+(?:a\s+|fully\s+)?remote/iu;
// "Remote" as the first word of a name ("Remote Sensing Lab", "Remote Access team") is not a work mode.
const REMOTE =
  /(?<![\p{L}\p{N}])(?:remote(?:ly)?(?!\s+(?:sensing|control|access|support|desktop|monitoring|sites?|areas?|hands|management|infrastructure)(?![\p{L}\p{N}]))|work(?:ing)?[\s-]from[\s-]home|wfh|telecommut(?:e|ing)|work from anywhere)(?![\p{L}\p{N}])/iu;

/**
 * True when a location text says the job can be done remotely ("Remote - India", "WFH"), and not
 * when "remote" only starts the name of a team or a site ("Remote Sensing Lab, Pune").
 */
export function isRemoteText(text: string): boolean {
  return REMOTE.test(text) && !NEGATED_REMOTE.test(text);
}

interface Part {
  raw: string;
  key: string;
  country: string | null;
  cities: readonly City[];
  /** The words of `raw` that named the city (the whole part unless found inside a longer phrase). */
  cityText: string;
  isRegion: boolean;
  /** Two upper-case letters: an ISO country code, a US state code, or neither. */
  code: string | null;
}

function makePart(raw: string): Part {
  const key = foldKey(raw);
  // "UK" is two capitals but neither an ISO code nor a US state: it stays a name.
  const code =
    /^[A-Z]{2}$/.test(raw) && (isCountryCode(raw) || usStateByCode(raw) !== undefined) ? raw : null;
  return {
    raw,
    key,
    // "IN", "CA", "DE" written as codes are resolved later, with the city as context.
    country: code === null ? countryCodeOfName(key) : null,
    cities: code === null ? citiesByKey(key) : [],
    cityText: raw,
    isRegion: code === null && regionsByKey(key).length > 0,
    code,
  };
}

function tidySegment(segment: string): string {
  return normalizeWhitespace(
    segment
      .replace(/(?<!\d)\d{4,6}(?!\d)/g, ' ')
      .replace(/^\s*(?:based in|located in|in|within|across|from|near|the)\s+/i, '')
      .replace(/\s+(?:metropolitan area|metro area|area|region|only)\s*$/i, '')
      .replace(/^[\s.:-]+|[\s.:-]+$/g, ''),
  );
}

/** Splits one comma-free segment into parts: "Dubai UAE" -> Dubai + UAE, "Dubai Marina" -> Dubai. */
function expandSegment(segment: string): Part[] {
  const whole = makePart(segment);
  if (whole.country !== null || whole.cities.length > 0 || whole.isRegion || whole.code !== null)
    return [whole];
  const words = segment.split(' ');
  if (words.length < 2) return [whole];

  const lastWord = words[words.length - 1] ?? '';
  if (/^[A-Z]{2}$/.test(lastWord) && (isCountryCode(lastWord) || usStateByCode(lastWord) !== undefined)) {
    return [...expandSegment(words.slice(0, -1).join(' ')), makePart(lastWord)];
  }
  for (let n = Math.min(words.length - 1, 6); n >= 1; n -= 1) {
    const suffix = words.slice(-n).join(' ');
    if (countryCodeOfName(foldKey(suffix)) !== null) {
      return [...expandSegment(words.slice(0, -n).join(' ')), makePart(suffix)];
    }
  }
  // A known city inside a longer phrase ("Dubai Internet City", "Greater Bengaluru").
  for (let n = Math.min(words.length - 1, 4); n >= 1; n -= 1) {
    for (let start = 0; start + n <= words.length; start += 1) {
      const gram = words.slice(start, start + n).join(' ');
      const cities = citiesByKey(foldKey(gram));
      if (cities.length > 0) return [{ ...whole, cities, cityText: gram }];
    }
  }
  return [whole];
}

function toParts(text: string): Part[] {
  const stripped = text.replace(WORK_MODE_WORDS, ' ');
  const parts: Part[] = [];
  for (const segment of stripped.split(/[,;|()[\]\n•·/]|\s[-–—]\s/)) {
    const tidy = tidySegment(segment);
    if (tidy !== '') parts.push(...expandSegment(tidy));
  }
  return parts;
}

function clip(value: string | null): string | null {
  if (value === null) return null;
  const clean = normalizeWhitespace(value);
  return clean === '' ? null : truncate(clean, MAX_PART);
}

// Words of a part that describes a site or an arrangement rather than naming a region or country.
const NOT_A_PLACE =
  /\d|\b(?:office|offices|hq|headquarters|campus|branch|centre|center|building|floor|tower|park|zone|district|area|downtown|city|street|road|time|shift|contract|permanent|temporary|flexible|travel|relocation|multiple|various|locations?|other|more)\b/;

/** "ON" for Ontario, "KA" for Karnataka, "NSW" for New South Wales: same first letter, letters in order. */
function abbreviates(abbreviation: string, name: string): boolean {
  const letters = foldKey(abbreviation);
  const target = foldKey(name);
  if (letters === '' || letters[0] !== target[0]) return false;
  let at = 0;
  for (const letter of letters) {
    at = target.indexOf(letter, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

function resolve(parts: Part[], raw: string): LocationValue {
  // "Atlanta, Georgia": the second part is the city's region, not the country of that name.
  for (const part of parts) {
    if (part.country === null) continue;
    const isRegionOfCity = parts.some(
      (other) =>
        other !== part &&
        other.cities.some(
          (c) => c.region !== null && foldKey(c.region) === part.key && c.country !== part.country,
        ),
    );
    if (isRegionOfCity) {
      part.country = null;
      part.isRegion = true;
    }
  }

  const countryPart = parts.findLast((part) => part.country !== null) ?? null;
  let country = countryPart?.country ?? null;
  let region: string | null = null;
  let city: string | null = null;

  const cityPart =
    parts.find((part) => part !== countryPart && part.cities.length > 0) ??
    (countryPart !== null && countryPart.cities.some((c) => c.country === country) ? countryPart : null);
  const knownCities = cityPart?.cities ?? [];

  const codePart =
    parts.findLast((part, index) => part.code !== null && (index > 0 || parts.length === 1)) ?? null;
  let codeUnresolved = false;
  if (codePart?.code != null) {
    const code = codePart.code;
    const state = usStateByCode(code);
    const iso = isCountryCode(code);
    if (country !== null) {
      if (state !== undefined && country === 'US') region = state.name;
    } else if (
      state !== undefined &&
      knownCities.some((c) => c.country === 'US' && c.region === state.name)
    ) {
      country = 'US';
      region = state.name;
    } else if (iso && knownCities.some((c) => c.country === code)) {
      country = code;
    } else if (state !== undefined && !iso) {
      country = 'US';
      region = state.name;
    } else if (iso && (state === undefined || parts.length === 1)) {
      // A code on its own ("IN", "CA") is a country field, not a US state.
      country = code;
    } else {
      // A code that is both a US state and a country ("CA", "IN", "MA") stays unresolved unless the
      // city settles it; the city is then kept as written instead of being placed in a default country.
      codeUnresolved = true;
    }
  }

  // "London, Ontario": a part AFTER the city that is not the default city's region (or is a place we
  // do not know at all) says this is another city of that name. The city is then kept as written
  // instead of being placed in the default country, exactly like an unresolved code.
  const defaultCity = knownCities[0];
  const defaultContradicted =
    country === null &&
    cityPart !== null &&
    defaultCity !== undefined &&
    parts.slice(parts.indexOf(cityPart) + 1).some((part) => {
      if (part.country !== null || part.cities.length > 0 || part.code !== null) return false;
      if (NOT_A_PLACE.test(part.key)) return false;
      if (/^[A-Z]{2,4}$/.test(part.raw)) {
        // An abbreviation we have no table for ("ON", "KA", "NSW"): it contradicts the default
        // city only when it cannot stand for that city's region.
        return (
          defaultCity.region !== null &&
          !knownCities.some((c) => c.region !== null && abbreviates(part.raw, c.region))
        );
      }
      return !regionsByKey(part.key).some((r) => knownCities.some((c) => c.country === r.country));
    });

  if (cityPart !== null) {
    const entry =
      country !== null
        ? knownCities.find((c) => c.country === country)
        : codeUnresolved || defaultContradicted
          ? undefined
          : knownCities[0];
    if (entry !== undefined) {
      city = entry.name;
      region = entry.region ?? region;
      country = entry.country;
    } else {
      city = cityPart.cityText;
    }
  }

  const regionPart = parts.find((part) => part !== cityPart && part !== countryPart && part.isRegion) ?? null;
  if (regionPart !== null && region === null) {
    const candidates = regionsByKey(regionPart.key);
    const match = country === null ? candidates[0] : candidates.find((r) => r.country === country);
    if (match !== undefined) {
      region = match.name;
      country = match.country;
    } else {
      region = regionPart.raw;
    }
  }

  // Free text in front of a known country: "Smalltown, Some Province, India".
  const anchor = countryPart ?? (codeUnresolved ? null : codePart);
  if (country !== null && anchor !== null) {
    const before = parts
      .slice(0, parts.indexOf(anchor))
      .filter(
        (part) => part !== cityPart && part !== regionPart && part.code === null && part.country === null,
      );
    if (city === null && cityPart === null) {
      city = before[0]?.raw ?? null;
      region ??= before[1]?.raw ?? null;
    } else if (region === null && cityPart !== null) {
      region = before.find((part) => parts.indexOf(part) > parts.indexOf(cityPart))?.raw ?? null;
    }
  }

  return { raw, city: clip(city), region: clip(region), country };
}

/**
 * Parses a location as written on a CV or a posting ("Dubai, UAE", "Bengaluru, Karnataka, India",
 * "Remote - India", "London, UK (Hybrid)") into city / region / ISO country. Unknown parts stay
 * null: nothing is guessed. `raw` keeps the text (whitespace-normalised, at most 300 characters).
 */
export function parseLocation(text: string): LocationValue {
  const raw = truncate(normalizeWhitespace(text), MAX_RAW);
  return resolve(toParts(raw), raw);
}

/**
 * Parses a text that may list several places ("Dubai / Abu Dhabi", "Bengaluru, Pune, Hyderabad",
 * "Dubai, UAE; Riyadh, KSA"). Always returns at least one value (the whole text parsed as one).
 */
export function parseLocations(text: string): LocationValue[] {
  const whole = parseLocation(text);
  const chunks = whole.raw
    .split(/[;|\n•/]|\s+or\s+/i)
    .map((chunk) => normalizeWhitespace(chunk))
    .filter((chunk) => chunk !== '');
  const results: LocationValue[] = [];
  const seen = new Set<string>();
  const push = (value: LocationValue): void => {
    if (value.city === null && value.region === null && value.country === null) return;
    const key = `${value.country ?? ''}|${value.region ?? ''}|${value.city ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(value);
  };

  for (const chunk of chunks) {
    const parsed = parseLocation(chunk);
    // Several known cities in one comma list are several places, not city + region.
    const cityParts = toParts(chunk).filter((part) => part.cities.length > 0 && part.country === null);
    const distinct = new Map<string, City>();
    for (const part of cityParts) {
      const entry = part.cities.find((c) => c.country === parsed.country) ?? part.cities[0];
      if (entry !== undefined) distinct.set(`${entry.country}|${entry.name}`, entry);
    }
    if (distinct.size >= 2) {
      for (const entry of distinct.values()) {
        push({
          raw: `${entry.name}, ${countryName(entry.country)}`,
          city: entry.name,
          region: entry.region,
          country: entry.country,
        });
      }
    } else {
      push(parsed);
    }
  }
  return results.length > 0 ? results : [whole];
}
