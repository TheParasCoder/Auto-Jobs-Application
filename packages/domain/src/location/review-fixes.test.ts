// Regression tests for the independent review of this package (finding 15): a city placed in the
// default country of its name although the text says otherwise, and "remote" read out of a name.
import { describe, expect, it } from 'vitest';

import { isRemoteText, locationFromTarget, locationsMatch, parseLocation } from './index';

describe('a known city followed by a place that contradicts its default country', () => {
  it('"London, Ontario" is not London, England', () => {
    const parsed = parseLocation('London, Ontario');
    expect(parsed).toMatchObject({ city: 'London', region: 'Ontario', country: 'CA' });
    expect(locationsMatch(parsed, locationFromTarget({ city: 'London', country: 'GB' }))).toBe(false);
  });

  it.each([
    ['London, ON', 'London'],
    ['Cambridge, Massachusetts', 'Cambridge'],
    ['Birmingham, Alabama', 'Birmingham'],
    ['Manchester, New Hampshire', 'Manchester'],
  ])('"%s" keeps the city as written and guesses no British country', (text, city) => {
    const parsed = parseLocation(text);
    expect(parsed.city).toBe(city);
    expect(parsed.country).not.toBe('GB');
  });

  it.each([
    ['London', 'London', 'GB'],
    ['London, England', 'London', 'GB'],
    ['London, UK', 'London', 'GB'],
    ['London, United Kingdom (Hybrid)', 'London', 'GB'],
    ['Toronto, ON', 'Toronto', 'CA'],
    ['Toronto, Ontario', 'Toronto', 'CA'],
    ['Bengaluru, Karnataka', 'Bengaluru', 'IN'],
    ['Bengaluru, KA', 'Bengaluru', 'IN'],
    ['Whitefield, Bengaluru', 'Bengaluru', 'IN'],
    ['Dubai Marina, Dubai', 'Dubai', 'AE'],
    ['Dubai, Jebel Ali Free Zone', 'Dubai', 'AE'],
    ['Dubai, Head Office', 'Dubai', 'AE'],
    ['Pune, 411001', 'Pune', 'IN'],
  ])('"%s" still resolves to %s, %s', (text, city, country) => {
    expect(parseLocation(text)).toMatchObject({ city, country });
  });
});

describe('isRemoteText reads a work mode, not a name', () => {
  it.each(['Remote Sensing Lab, Pune', 'Remote Access Team - Dubai', 'Remote Support Centre, Bengaluru'])(
    '"%s" is not remote',
    (text) => {
      expect(isRemoteText(text)).toBe(false);
    },
  );

  it('still finds the city behind such a name', () => {
    expect(parseLocation('Remote Sensing Lab, Pune')).toMatchObject({ city: 'Pune', country: 'IN' });
  });

  it.each(['Remote', 'Remote - India', 'Fully remote (EMEA)', 'Dubai or Remote', 'WFH', 'Remote, Pune'])(
    '"%s" is remote',
    (text) => {
      expect(isRemoteText(text)).toBe(true);
    },
  );
});
