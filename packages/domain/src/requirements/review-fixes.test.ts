// Regression tests for the independent review of this package (finding 7): the experience
// requirement was read from company boilerplate and from a neighbouring sentence.
import { describe, expect, it } from 'vitest';

import { parseExperienceRequirement } from './index';

describe('parseExperienceRequirement: whose experience is it', () => {
  it.each<[string, number]>([
    [
      'Acme has over 25 years of experience delivering networks. Requirements: 3+ years of experience in networking.',
      3,
    ],
    ['Join a team with 15+ years combined experience; you need 2+ years', 2],
    ['We have more than 30 years of experience in the region.\n- 4+ years of experience in IT support', 4],
    [
      'Our engineers bring 20+ years of collective experience. You should have at least 5 years of experience.',
      5,
    ],
    ['Founded in 1998, we bring 25+ years of expertise. Minimum 2 years of helpdesk experience.', 2],
    ['Globex boasts 40 years of experience in logistics.\nRequirements\n• 6+ years in network operations', 6],
  ])('skips the company and reads the requirement: %s', (text, minYears) => {
    expect(parseExperienceRequirement(text)?.minYears).toBe(minYears);
  });

  it.each([
    'Acme has over 25 years of experience delivering networks.',
    'Join a team with 15+ years combined experience.',
    'We have been building networks for more than 30 years of experience and counting.',
  ])('reads no requirement from boilerplate alone: %s', (text) => {
    expect(parseExperienceRequirement(text)).toBeNull();
  });

  it('does not borrow "experience" from the next sentence', () => {
    expect(parseExperienceRequirement('Contract: 2 years. 1+ year of experience')).toMatchObject({
      minYears: 1,
      matched: '1+ year',
    });
    expect(
      parseExperienceRequirement('Contract length: 2 years. Experience with Fortinet is a plus.'),
    ).toBeNull();
    // An abbreviation dot followed by the qualifier is still one phrase.
    expect(parseExperienceRequirement('Experience: 5 yrs. minimum')?.minYears).toBe(5);
  });

  it('prefers the figure in a requirement sentence over a higher one elsewhere', () => {
    expect(
      parseExperienceRequirement(
        'The role supports systems with 10+ years of operational history and experience behind them. You must have 3+ years of experience.',
      )?.minYears,
    ).toBe(3);
    expect(
      parseExperienceRequirement('Minimum 3 years of experience. 5+ years of experience would be a bonus.')
        ?.minYears,
    ).toBe(3);
  });

  it.each<[string, number]>([
    ['We require 5+ years of experience', 5],
    ['We are looking for someone with 4+ years of experience in IT support', 4],
    ['Our ideal candidate has 6 years of experience', 6],
    ['The candidate has 3+ years of hands-on experience', 3],
    ['Have 3+ years of experience in networking', 3],
    ['Must have 5 years of experience', 5],
    ['Experience leading a team: 4+ years', 4],
    ['5+ years of experience in IT support. 2+ years with Fortinet.', 5],
  ])('still reads an ordinary requirement: %s', (text, minYears) => {
    expect(parseExperienceRequirement(text)?.minYears).toBe(minYears);
  });
});
