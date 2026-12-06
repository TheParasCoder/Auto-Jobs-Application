import { describe, expect, it } from 'vitest';

import {
  detectEmploymentType,
  detectSponsorshipStatement,
  detectWorkMode,
  parseExperienceRequirement,
} from './index';

describe('parseExperienceRequirement', () => {
  it.each<[string, number, number | null]>([
    ['5+ years', 5, null],
    ['5 + years of experience', 5, null],
    ['5+ yrs in network operations', 5, null],
    ['5 years+ in a NOC', 5, null],
    ['minimum 3 years', 3, null],
    ['Minimum of 3 years in a similar role', 3, null],
    ['Min. 2 yrs experience', 2, null],
    ['at least two years', 2, null],
    ['At least 4 years of hands-on experience with Fortinet', 4, null],
    ['3-5 years', 3, 5],
    ['3 – 5 years of experience', 3, 5],
    ['3 to 5 years experience', 3, 5],
    ['two to four years of relevant experience', 2, 4],
    ['3-5+ years', 3, 5],
    ['five (5) years of experience', 5, null],
    ['2 years of experience in IT support', 2, null],
    ["8 years' experience", 8, null],
    ['Experience: 6 years', 6, null],
    ['more than 7 years of experience', 7, null],
    ['2.5 years of experience', 2.5, null],
    ['18 months of experience', 1.5, null],
    ['6-12 months experience on a service desk', 0.5, 1],
    ['up to 3 years of experience', 0, 3],
    ['1 year experience', 1, null],
    ['5 years or more', 5, null],
    ['10 years and above', 10, null],
  ])('%j -> min %d, max %j', (text, minYears, maxYears) => {
    expect(parseExperienceRequirement(text)).toMatchObject({ minYears, maxYears });
  });

  it('takes the highest minimum when a posting states several figures', () => {
    const text = [
      'Requirements',
      '- 5+ years of experience in network engineering',
      '- 2+ years with Fortinet firewalls',
      '- CCNA is a plus',
    ].join('\n');
    expect(parseExperienceRequirement(text)).toEqual({ minYears: 5, maxYears: null, matched: '5+ years' });
    expect(parseExperienceRequirement('2+ years Python. 6-8 years overall experience.')).toMatchObject({
      minYears: 6,
      maxYears: 8,
    });
  });

  it.each([
    'We have served customers for over 30 years.',
    'Founded 20+ years ago, we are a market leader.',
    'Candidates must be at least 18 years of age.',
    'Applicants aged 21 years or more may apply.',
    '2 year renewable contract',
    '3 year hardware warranty included',
    'Minimum 6 months contract',
    'Open 24 hours, 7 days',
    'Graduated in 2015 years ago',
    'No experience needed',
    '5-3 years of experience',
    '',
  ])('finds no requirement in %j', (text) => {
    expect(parseExperienceRequirement(text)).toBeNull();
  });

  it('ignores a company-history sentence next to the real requirement', () => {
    const text = 'For over 40 years we have built networks. You bring 3+ years of experience.';
    expect(parseExperienceRequirement(text)).toMatchObject({ minYears: 3, maxYears: null });
  });
});

describe('detectSponsorshipStatement', () => {
  it.each([
    'No visa sponsorship is available for this role.',
    'We are unable to sponsor work visas at this time.',
    'Sponsorship is not available.',
    'Visa sponsorship: not provided',
    'This position is not eligible for visa sponsorship.',
    'Applicants must have the right to work in the UAE without sponsorship.',
    'We do not offer sponsorship for this position.',
    "We can't sponsor visas for this role.",
    'The company will not sponsor applicants for work visas.',
    'Candidates must be authorised to work without the need for employer sponsorship.',
    'No sponsorship.',
  ])('unavailable: %j', (text) => {
    expect(detectSponsorshipStatement(text)).toMatchObject({ available: false });
  });

  it.each([
    'Visa sponsorship is available for the right candidate.',
    'Visa sponsorship provided.',
    'We will sponsor your employment visa.',
    'Employment visa provided by the company.',
    'Sponsorship available.',
    'The company sponsors work visas.',
    'Benefits: visa and medical insurance provided',
    'This employer offers visa sponsorship.',
  ])('available: %j', (text) => {
    expect(detectSponsorshipStatement(text)).toMatchObject({ available: true });
  });

  it.each([
    'We sponsor the local football team.',
    'Great benefits and a friendly team.',
    'Valid UAE driving licence required.',
    '',
  ])('nothing stated: %j', (text) => {
    expect(detectSponsorshipStatement(text)).toBeNull();
  });

  it('returns the sentence as a snippet and lets a "no" win over a "yes"', () => {
    const text =
      'Great team.\nVisa sponsorship is available for senior hires. We do not sponsor contractors.\nApply now.';
    const result = detectSponsorshipStatement(text);
    expect(result?.available).toBe(false);
    expect(result?.snippet).toContain('do not sponsor contractors');
    expect(result?.snippet).not.toContain('Apply now');
  });
});

describe('detectWorkMode', () => {
  it.each<[string, string | null]>([
    ['Hybrid', 'hybrid'],
    ['Dubai, UAE (Hybrid)', 'hybrid'],
    ['Hybrid - 3 days in the office', 'hybrid'],
    ['Remote', 'remote'],
    ['Remote - India', 'remote'],
    ['Fully remote', 'remote'],
    ['This is a 100% remote position open to candidates across India.', 'remote'],
    ['You can work from home and keep flexible hours in this customer-facing support position.', 'remote'],
    ['Work mode: Remote', 'remote'],
    ['WFH', 'remote'],
    ['On-site', 'onsite'],
    ['Onsite, Abu Dhabi', 'onsite'],
    ['On site at the client premises', 'onsite'],
    ['This role is office-based in Dubai Internet City and reports to the IT manager.', 'onsite'],
    ['Not remote', 'onsite'],
    ['This is not a remote role.', 'onsite'],
    ['Remote with on-site visits every quarter', 'hybrid'],
    ['Dubai, UAE', null],
    [
      'Provide remote support to branch offices and troubleshoot remote sites using remote desktop tools for all users.',
      null,
    ],
    [
      'Configure remote access VPN for 400 users across three countries and maintain the documentation.',
      null,
    ],
    ['', null],
  ])('%j -> %j', (text, expected) => {
    expect(detectWorkMode(text)).toBe(expected);
  });
});

describe('detectEmploymentType', () => {
  it.each<[string, string | null]>([
    ['Full-time', 'full_time'],
    ['Full time', 'full_time'],
    ['FULLTIME', 'full_time'],
    ['Permanent', 'full_time'],
    ['Part-time', 'part_time'],
    ['part time (20 hours)', 'part_time'],
    ['Contract', 'contract'],
    ['Contractor', 'contract'],
    ['6-month contract', 'contract'],
    ['Fixed-term', 'contract'],
    ['Contract to hire', 'contract'],
    ['Full-time contract role', 'contract'],
    ['Employment type: Contract', 'contract'],
    ['Temporary', 'temporary'],
    ['Temp', 'temporary'],
    ['Seasonal', 'temporary'],
    ['Internship', 'internship'],
    ['Intern', 'internship'],
    ['Full-time internship', 'internship'],
    ['Freelance', 'freelance'],
    ['Freelancer (remote)', 'freelance'],
    [
      'Negotiate vendor contracts and manage the contract lifecycle for all regional hardware suppliers.',
      null,
    ],
    ['International team, internal tools, temperature sensors', null],
    ['Network Engineer', null],
    ['', null],
  ])('%j -> %j', (text, expected) => {
    expect(detectEmploymentType(text)).toBe(expected);
  });
});
