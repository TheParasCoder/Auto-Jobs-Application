import type { LocationValue } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  canonicalCityKey,
  CITIES,
  COUNTRIES,
  countryCodeOf,
  countryName,
  formatLocation,
  isCountryCode,
  isRemoteText,
  locationFromTarget,
  locationsMatch,
  matchesAnyLocation,
  parseLocation,
  parseLocations,
  REGIONS,
} from './index';

describe('country table', () => {
  it('holds the 249 ISO 3166-1 entries with unique codes and names', () => {
    expect(COUNTRIES).toHaveLength(249);
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(249);
    expect(new Set(COUNTRIES.map((c) => c.name)).size).toBe(249);
    for (const country of COUNTRIES) {
      expect(country.code).toMatch(/^[A-Z]{2}$/);
      expect(country.name.trim()).toBe(country.name);
      expect(country.name.length).toBeGreaterThan(2);
    }
  });

  it.each<[string, string | null]>([
    ['UAE', 'AE'],
    ['U.A.E.', 'AE'],
    ['United Arab Emirates', 'AE'],
    ['united arab emirates', 'AE'],
    ['India', 'IN'],
    ['IN', 'IN'],
    ['in', null],
    ['USA', 'US'],
    ['U.S.', 'US'],
    ['United States of America', 'US'],
    ['UK', 'GB'],
    ['England', 'GB'],
    ['KSA', 'SA'],
    ['Türkiye', 'TR'],
    ['Turkey', 'TR'],
    ["Cote d'Ivoire", 'CI'],
    ['Ivory Coast', 'CI'],
    ['South Korea', 'KR'],
    ['Czech Republic', 'CZ'],
    ['The Netherlands', 'NL'],
    ['Atlantis', null],
    ['ZZ', null],
    ['', null],
  ])('countryCodeOf(%j) -> %j', (text, expected) => {
    expect(countryCodeOf(text)).toBe(expected);
  });

  it('names codes', () => {
    expect(countryName('AE')).toBe('United Arab Emirates');
    expect(countryName('IN')).toBe('India');
    expect(countryName('ZZ')).toBe('ZZ');
    expect(isCountryCode('GB')).toBe(true);
    expect(isCountryCode('UK')).toBe(false);
    expect(isCountryCode('gb')).toBe(false);
  });
});

describe('gazetteer', () => {
  it('uses only countries of the table and covers the UAE and India well', () => {
    for (const city of CITIES) expect(isCountryCode(city.country), city.name).toBe(true);
    for (const region of REGIONS) expect(isCountryCode(region.country), region.name).toBe(true);
    expect(CITIES.filter((c) => c.country === 'AE').length).toBeGreaterThanOrEqual(7);
    expect(CITIES.filter((c) => c.country === 'IN').length).toBeGreaterThanOrEqual(40);
    expect(REGIONS.filter((r) => r.country === 'US' && r.code !== null)).toHaveLength(51);
  });

  it('resolves aliases to one key', () => {
    expect(canonicalCityKey('Bangalore', 'IN')).toBe(canonicalCityKey('Bengaluru', 'IN'));
    expect(canonicalCityKey('Bombay', null)).toBe('mumbai');
    expect(canonicalCityKey('Smalltown', 'IN')).toBe('smalltown');
  });
});

describe('parseLocation', () => {
  it.each<[string, string | null, string | null, string | null]>([
    ['Dubai, UAE', 'Dubai', 'Dubai', 'AE'],
    ['Dubai, United Arab Emirates', 'Dubai', 'Dubai', 'AE'],
    ['dubai', 'Dubai', 'Dubai', 'AE'],
    ['Abu Dhabi - UAE', 'Abu Dhabi', 'Abu Dhabi', 'AE'],
    ['Dubai UAE', 'Dubai', 'Dubai', 'AE'],
    ['Dubai, AE', 'Dubai', 'Dubai', 'AE'],
    ['Dubai Internet City, Dubai, U.A.E.', 'Dubai', 'Dubai', 'AE'],
    ['Bengaluru, India', 'Bengaluru', 'Karnataka', 'IN'],
    ['Bangalore, Karnataka, India', 'Bengaluru', 'Karnataka', 'IN'],
    ['Bengaluru, IN', 'Bengaluru', 'Karnataka', 'IN'],
    ['Bengaluru 560001, India', 'Bengaluru', 'Karnataka', 'IN'],
    ['Greater Bengaluru Area', 'Bengaluru', 'Karnataka', 'IN'],
    ['Pune', 'Pune', 'Maharashtra', 'IN'],
    ['Gurgaon, Haryana', 'Gurugram', 'Haryana', 'IN'],
    ['Delhi, India', 'New Delhi', 'Delhi', 'IN'],
    ['Karnataka, India', null, 'Karnataka', 'IN'],
    ['Karnataka', null, 'Karnataka', 'IN'],
    ['Whitefield, Karnataka, India', 'Whitefield', 'Karnataka', 'IN'],
    ['Smalltown, Some Province, India', 'Smalltown', 'Some Province', 'IN'],
    ['India', null, null, 'IN'],
    ['IN', null, null, 'IN'],
    ['AE', null, null, 'AE'],
    ['Remote - India', null, null, 'IN'],
    ['India (Remote)', null, null, 'IN'],
    ['Dubai, UAE (Hybrid)', 'Dubai', 'Dubai', 'AE'],
    ['Remote', null, null, null],
    ['London, UK', 'London', 'England', 'GB'],
    ['London', 'London', 'England', 'GB'],
    ['Singapore', 'Singapore', 'Singapore', 'SG'],
    ['Hyderabad', 'Hyderabad', 'Telangana', 'IN'],
    ['Hyderabad, Pakistan', 'Hyderabad', 'Sindh', 'PK'],
    ['San Francisco, CA', 'San Francisco', 'California', 'US'],
    ['Toronto, CA', 'Toronto', 'Ontario', 'CA'],
    ['Toronto, ON', 'Toronto', 'Ontario', 'CA'],
    ['Austin, TX, USA', 'Austin', 'Texas', 'US'],
    ['Smalltown, TX', 'Smalltown', 'Texas', 'US'],
    ['Atlanta, Georgia', 'Atlanta', 'Georgia', 'US'],
    ['Tbilisi, Georgia', 'Tbilisi', null, 'GE'],
    ['Washington, DC', 'Washington', 'District of Columbia', 'US'],
    ['Zürich, Switzerland', 'Zurich', 'Zurich', 'CH'],
    ['München', 'Munich', 'Bavaria', 'DE'],
    ['Riyadh, KSA', 'Riyadh', 'Riyadh', 'SA'],
    ['Middle East', null, null, null],
    ['Multiple locations', null, null, null],
    ['', null, null, null],
  ])('%j -> city %j, region %j, country %j', (text, city, region, country) => {
    expect(parseLocation(text)).toEqual({ raw: text, city, region, country });
  });

  it('does not guess when a two-letter code is ambiguous', () => {
    // MA is Massachusetts and Morocco; the gazetteer's Cambridge is the English one.
    expect(parseLocation('Cambridge, MA')).toEqual({
      raw: 'Cambridge, MA',
      city: 'Cambridge',
      region: null,
      country: null,
    });
    expect(parseLocation('Springfield, IL')).toEqual({
      raw: 'Springfield, IL',
      city: null,
      region: null,
      country: null,
    });
  });

  it('normalises and caps the raw text', () => {
    expect(parseLocation('  Dubai ,\n UAE ').raw).toBe('Dubai , UAE');
    const long = parseLocation(`Dubai, UAE ${'x'.repeat(500)}`);
    expect(long.raw.length).toBeLessThanOrEqual(300);
  });
});

describe('parseLocations', () => {
  it.each<[string, string[]]>([
    ['Dubai / Abu Dhabi', ['Dubai|AE', 'Abu Dhabi|AE']],
    ['Dubai, UAE; Riyadh, KSA', ['Dubai|AE', 'Riyadh|SA']],
    ['Bengaluru, Pune, Hyderabad', ['Bengaluru|IN', 'Pune|IN', 'Hyderabad|IN']],
    ['Bengaluru or Pune, India', ['Bengaluru|IN', 'Pune|IN']],
    ['Dubai, Dubai, UAE', ['Dubai|AE']],
    ['Atlanta, Georgia', ['Atlanta|US']],
    ['Trinidad and Tobago', ['null|TT']],
  ])('%j -> %j', (text, expected) => {
    expect(parseLocations(text).map((l) => `${l.city}|${l.country}`)).toEqual(expected);
  });

  it('always returns at least the whole text', () => {
    expect(parseLocations('Somewhere odd')).toEqual([
      { raw: 'Somewhere odd', city: null, region: null, country: null },
    ]);
  });
});

describe('isRemoteText', () => {
  it.each<[string, boolean]>([
    ['Remote', true],
    ['Remote - India', true],
    ['Fully remote (UAE)', true],
    ['Work from home', true],
    ['WFH', true],
    ['work-from-home', true],
    ['Dubai, UAE', false],
    ['Not remote', false],
    ['No remote work', false],
    ['Non-remote role', false],
    ['Remotely managed sites', true],
    ['Premote', false],
    ['', false],
  ])('%j -> %j', (text, expected) => {
    expect(isRemoteText(text)).toBe(expected);
  });
});

describe('locationsMatch', () => {
  const loc = (text: string): LocationValue => parseLocation(text);

  it.each<[string, string, boolean]>([
    ['Dubai, UAE', 'dubai', true],
    ['Dubai, UAE', 'Abu Dhabi, UAE', false],
    ['Dubai, UAE', 'UAE', true],
    ['United Arab Emirates', 'Sharjah', true],
    ['Bangalore', 'Bengaluru, India', true],
    ['Bengaluru, India', 'Pune, India', false],
    ['India', 'UAE', false],
    ['Hyderabad, India', 'Hyderabad, Pakistan', false],
    ['Smalltown, India', 'SMALLTOWN, India', true],
    ['Smalltown, India', 'Othertown, India', false],
    ['Tech Park West', 'tech park west campus', true],
    ['Tech Park West', 'Harbour Front', false],
    ['Remote', 'Dubai, UAE', false],
    ['', '', false],
  ])('%j vs %j -> %j', (a, b, expected) => {
    expect(locationsMatch(loc(a), loc(b))).toBe(expected);
    expect(locationsMatch(loc(b), loc(a))).toBe(expected);
  });

  it('matches a city written by hand against unparsed text', () => {
    const target: LocationValue = { raw: 'Al Quoz', city: 'Al Quoz', region: null, country: null };
    expect(locationsMatch(target, loc('Warehouse 4, Al Quoz Industrial'))).toBe(true);
  });

  it('matches against a list of targets', () => {
    const targets = [
      locationFromTarget({ city: 'Dubai', country: 'AE' }),
      locationFromTarget({ city: null, country: 'IN' }),
    ];
    expect(matchesAnyLocation(loc('Pune, India'), targets)).toBe(true);
    expect(matchesAnyLocation(loc('Abu Dhabi, UAE'), targets)).toBe(false);
    expect(matchesAnyLocation(loc('Dubai'), [])).toBe(false);
  });
});

describe('locationFromTarget / formatLocation', () => {
  it('builds values from structured targets', () => {
    expect(locationFromTarget({ city: 'bangalore', country: 'IN' })).toEqual({
      raw: 'Bengaluru, India',
      city: 'Bengaluru',
      region: 'Karnataka',
      country: 'IN',
    });
    expect(locationFromTarget({ city: 'Smalltown', country: 'AE' })).toEqual({
      raw: 'Smalltown, United Arab Emirates',
      city: 'Smalltown',
      region: null,
      country: 'AE',
    });
    expect(locationFromTarget({ city: null, country: 'AE' })).toEqual({
      raw: 'United Arab Emirates',
      city: null,
      region: null,
      country: 'AE',
    });
  });

  it.each<[string, string]>([
    ['Dubai, UAE', 'Dubai, United Arab Emirates'],
    ['Bangalore', 'Bengaluru, India'],
    ['Karnataka', 'Karnataka, India'],
    ['Singapore', 'Singapore'],
    ['India', 'India'],
    ['Somewhere odd', 'Somewhere odd'],
  ])('formatLocation(parse(%j)) -> %j', (text, expected) => {
    expect(formatLocation(parseLocation(text))).toBe(expected);
  });

  it('can include the region', () => {
    expect(formatLocation(parseLocation('Bengaluru'), { region: true })).toBe('Bengaluru, Karnataka, India');
    expect(formatLocation(parseLocation('Dubai'), { region: true })).toBe('Dubai, United Arab Emirates');
  });
});
