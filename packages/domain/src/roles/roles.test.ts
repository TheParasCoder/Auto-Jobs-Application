import type { ProfileData } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import { isKnownSkill } from '../skills';

import {
  bestTitleSimilarity,
  displayTitle,
  getRoleFamily,
  normalizeTitle,
  ROLE_FAMILIES,
  roleFamilyOf,
  suggestTitles,
  titleSimilarity,
  titleTokenSet,
} from './index';

function field<T>(value: T | null) {
  return { value, confidence: null, evidence: [], origin: 'user' as const, confirmed: value !== null };
}

type Role = ProfileData['roles'][number];
type Skill = ProfileData['skills'][number];

function role(
  id: string,
  title: string,
  start: string | null,
  end: Role['end'],
  extra: Partial<Role> = {},
): Role {
  return {
    id,
    origin: 'extracted',
    confirmed: true,
    confidence: 0.9,
    evidence: [],
    title,
    employer: null,
    location: null,
    start,
    end,
    description: null,
    skills: [],
    ...extra,
  };
}

function skill(skillId: string, extra: Partial<Skill> = {}): Skill {
  return {
    id: `s-${skillId}`,
    origin: 'extracted',
    confirmed: true,
    confidence: 0.8,
    evidence: [],
    skillId,
    label: skillId,
    ...extra,
  };
}

function profile(roles: Role[], skills: Skill[]): ProfileData {
  return {
    contact: {
      fullName: field('Asha Verma'),
      email: field(null),
      phone: field(null),
      location: field(null),
      links: [],
    },
    headline: field(null),
    summary: field(null),
    roles,
    skills,
    education: [],
    certifications: [],
    languages: [],
    experience: { suggestedTotalMonths: null, snapshotDate: null, intervals: [], notCounted: [] },
  };
}

describe('normalizeTitle', () => {
  it.each([
    ['Senior Network Engineer', 'network engineer'],
    ['Sr. Network Engineer II', 'network engineer'],
    ['Jr Software Developer', 'software developer'],
    ['Lead DevOps Engineer', 'devops engineer'],
    ['Principal  Engineer,   Platform', 'engineer platform'],
    ['Staff Software Engineer III', 'software engineer'],
    ['AV Support Technician (part-time)', 'av support technician'],
    ['IT Support Engineer - L2', 'it support engineer'],
    ['Support Engineer Level 2', 'support engineer'],
    ['Front-End Developer', 'front end developer'],
    ['C++ / C# Developer', 'c++ c# developer'],
    ['.NET Developer', '.net developer'],
    ['R&D Engineer', 'r and d engineer'],
    ['Ingénieur Réseau', 'ingenieur reseau'],
    ['Lead', 'lead'],
    ['   ', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });

  it('exposes the token set and a display form', () => {
    expect([...titleTokenSet('Senior Network Engineer')]).toEqual(['network', 'engineer']);
    expect(titleTokenSet('').size).toBe(0);
    expect(displayTitle(' AV Support Technician (part-time) ')).toBe('AV Support Technician');
    expect(displayTitle('Network Engineer - ')).toBe('Network Engineer');
  });
});

describe('ROLE_FAMILIES', () => {
  it('has unique ids and the families the specification names', () => {
    const ids = ROLE_FAMILIES.map((family) => family.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of [
      'it-support',
      'network-engineer',
      'av-support',
      'sysadmin',
      'security',
      'devops',
      'software',
      'data',
      'qa',
      'product',
      'project',
    ]) {
      expect(getRoleFamily(id), id).toBeDefined();
    }
  });

  it('references only skills of the taxonomy', () => {
    for (const family of ROLE_FAMILIES) {
      for (const skillId of family.relatedSkillIds)
        expect(isKnownSkill(skillId), `${family.id}: ${skillId}`).toBe(true);
    }
  });

  it('never lists one title in two families', () => {
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const family of ROLE_FAMILIES) {
      for (const alias of [family.title, ...family.aliases]) {
        const key = normalizeTitle(alias);
        const previous = owner.get(key);
        if (previous !== undefined && previous !== family.id)
          clashes.push(`${key}: ${previous} / ${family.id}`);
        owner.set(key, family.id);
      }
    }
    expect(clashes).toEqual([]);
  });
});

describe('roleFamilyOf', () => {
  it.each<[string, string | null]>([
    ['IT Support Engineer', 'it-support'],
    ['Desktop Support Engineer', 'it-support'],
    ['Helpdesk Engineer', 'it-support'],
    ['IT Support Specialist', 'it-support'],
    ['Technical Support Engineer', 'it-support'],
    ['Network Engineer', 'network-engineer'],
    ['Network Administrator', 'network-engineer'],
    ['NOC Engineer', 'network-engineer'],
    ['Senior Network Engineer - Dubai', 'network-engineer'],
    ['AV Support Engineer', 'av-support'],
    ['Audio Visual Technician', 'av-support'],
    ['AV Engineer', 'av-support'],
    ['AV Technician', 'av-support'],
    ['AV Support Technician (part-time)', 'av-support'],
    ['Senior Network Security Engineer', 'security'],
    ['Software Engineer in Test', 'qa'],
    ['Sr. Software Engineer', 'software'],
    ['Site Reliability Engineer', 'devops'],
    ['Product Owner', 'product'],
    ['Data Analyst', 'data'],
    ['Developer', 'software'],
    ['Lead Developer Advocate', null],
    ['Chef de Partie', null],
    ['', null],
  ])('%j -> %j', (title, expected) => {
    expect(roleFamilyOf(title)?.id ?? null).toBe(expected);
  });
});

describe('titleSimilarity', () => {
  it('is 1.0 for the same normalised title', () => {
    expect(titleSimilarity('Senior Network Engineer', 'network engineer II')).toBe(1);
    expect(titleSimilarity('IT Support Engineer', 'IT Support Engineer')).toBe(1);
  });

  it.each<[string, string]>([
    ['IT Support Engineer', 'Helpdesk Engineer'],
    ['Network Engineer', 'NOC Engineer'],
    ['AV Technician', 'Audio Visual Engineer'],
    ['Software Developer', 'Programmer'],
  ])('is at least 0.8 and below 1 within one family: %j / %j', (a, b) => {
    const score = titleSimilarity(a, b);
    expect(score).toBeGreaterThanOrEqual(0.8);
    expect(score).toBeLessThan(1);
    expect(titleSimilarity(b, a)).toBe(score);
  });

  it('ranks closer wording higher inside a family', () => {
    expect(titleSimilarity('IT Support Engineer', 'IT Support Specialist')).toBeGreaterThan(
      titleSimilarity('IT Support Engineer', 'Helpdesk Technician'),
    );
  });

  it.each<[string, string, number]>([
    ['Network Engineer', 'Software Engineer', 0.333],
    ['Network Engineer', 'Pastry Chef', 0],
    ['Warehouse Supervisor', 'Warehouse Manager', 0.333],
    ['Ruby Developer', 'Ruby Developer Berlin', 0.667],
  ])('falls back to token Jaccard across families: %j / %j -> %f', (a, b, expected) => {
    expect(titleSimilarity(a, b)).toBe(expected);
  });

  it('is 0 when either title is empty', () => {
    expect(titleSimilarity('', 'Network Engineer')).toBe(0);
    expect(titleSimilarity('()', '')).toBe(0);
  });

  it('picks the best candidate', () => {
    expect(bestTitleSimilarity('NOC Engineer', ['Pastry Chef', 'Network Engineer'])).toBeGreaterThanOrEqual(
      0.8,
    );
    expect(bestTitleSimilarity('NOC Engineer', [])).toBe(0);
  });
});

describe('suggestTitles', () => {
  const asha = profile(
    [
      role('r2', 'IT Support Engineer', '2018-06', '2021-02', { employer: 'Globex Systems' }),
      role('r3', 'AV Support Technician (part-time)', '2019-01', '2019-12', { employer: 'Initech Events' }),
      role('r1', 'Network Engineer', '2021-03', 'present', { employer: 'Acme Networks' }),
    ],
    [
      'fortinet',
      'cisco',
      'vpn',
      'tcp-ip',
      'dns',
      'dhcp',
      'active-directory',
      'microsoft-365',
      'windows-server',
      'wifi',
      'itil',
      'crestron',
      'zoom-rooms',
    ].map((id) => skill(id)),
  );

  it('lists confirmed roles most recent first, each with a reason', () => {
    const titles = suggestTitles(asha, 3);
    expect(titles).toEqual([
      { title: 'Network Engineer', reason: 'Your current role at Acme Networks' },
      { title: 'IT Support Engineer', reason: 'Your previous role at Globex Systems (2018-06 to 2021-02)' },
      { title: 'AV Support Technician', reason: 'Your previous role at Initech Events (2019-01 to 2019-12)' },
    ]);
  });

  it('adds role families backed by the candidate skills, without repeating a role title', () => {
    const titles = suggestTitles(asha, 20);
    const names = titles.map((t) => t.title);
    expect(names.slice(0, 3)).toEqual(['Network Engineer', 'IT Support Engineer', 'AV Support Technician']);
    expect(names).toContain('System Administrator');
    expect(names).toContain('AV Support Engineer');
    expect(new Set(names.map(normalizeTitle)).size).toBe(names.length);
    const sysadmin = titles.find((t) => t.title === 'System Administrator');
    expect(sysadmin?.reason).toMatch(/^Matches \d+ of your skills: /);
    for (const t of titles) expect(t.reason.length).toBeLessThanOrEqual(300);
  });

  it('ignores unconfirmed roles and skills without confirmation or evidence', () => {
    const draft = profile(
      [role('r1', 'Network Engineer', '2021-03', 'present', { confirmed: false })],
      [skill('docker', { confirmed: false }), skill('kubernetes', { confirmed: false })],
    );
    expect(suggestTitles(draft)).toEqual([]);
  });

  it('counts evidence-backed skills that are not confirmed yet', () => {
    const evidence = [{ text: 'Docker, Kubernetes', page: 1, line: 3, cvAssetId: null }];
    const draft = profile(
      [],
      [skill('docker', { confirmed: false, evidence }), skill('kubernetes', { confirmed: false, evidence })],
    );
    expect(suggestTitles(draft).map((t) => t.title)).toContain('DevOps Engineer');
  });

  it('honours max and returns nothing for an empty profile', () => {
    expect(suggestTitles(asha, 1)).toHaveLength(1);
    expect(suggestTitles(asha, 0)).toEqual([]);
    expect(suggestTitles(profile([], []))).toEqual([]);
  });
});
