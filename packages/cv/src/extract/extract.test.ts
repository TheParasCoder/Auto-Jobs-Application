import type { Evidence, ProfileData } from '@jaa/contracts';
import { MAX_EVIDENCE_TEXT, ProfileDataSchema } from '@jaa/contracts';
import type { ParsableCvFixtureName } from '@jaa/fixtures/cv';
import {
  EXPECTATIONS,
  INJECTION_HEADING,
  INJECTION_TEXT,
  readCvFixture,
  SNAPSHOT_DATE,
} from '@jaa/fixtures/cv';
import { describe, expect, it } from 'vitest';

import { parseCv } from '../parse';
import type { PositionedRun } from '../testing/pdf-builder';
import { makePositionedPdf } from '../testing/pdf-builder';
import { documentText } from '../text';
import type { ExtractedDocument, ExtractedLink, TextLine } from '../types';

import type { ExtractProfileResult } from './index';
import {
  CONFIDENCE,
  EXTRACTION_WARNINGS,
  extractProfile,
  HEADING_VOCABULARY,
  MAX_EXTRACTION_LINES,
  YEAR_ONLY_NOT_COUNTED_REASON,
} from './index';

const CV_ASSET_ID = '7d0f3f5e-2b7a-4c1d-9e6f-3a5b8c2d1e4f';
const FIXTURES = Object.keys(EXPECTATIONS) as ParsableCvFixtureName[];
const ASHA_VARIANTS: ParsableCvFixtureName[] = ['asha-verma-two-column.pdf', 'asha-verma.docx'];

const parsed = new Map<string, Promise<ExtractedDocument>>();
function load(name: ParsableCvFixtureName): Promise<ExtractedDocument> {
  let document = parsed.get(name);
  if (document === undefined) {
    document = parseCv(readCvFixture(name));
    parsed.set(name, document);
  }
  return document;
}

async function extractFixture(name: ParsableCvFixtureName): Promise<ExtractProfileResult> {
  return extractProfile(await load(name), { snapshotDate: SNAPSHOT_DATE, cvAssetId: CV_ASSET_ID });
}

interface SyntheticLine {
  text: string;
  bold?: boolean;
  fontSize?: number;
  x?: number;
}

/** A document built by hand, laid out like a single-column PDF page. */
function makeDocument(
  lines: readonly (string | SyntheticLine)[],
  kind: 'pdf' | 'docx' = 'pdf',
  links: ExtractedLink[] = [],
): ExtractedDocument {
  const textLines: TextLine[] = lines.map((entry, i) => {
    const line = typeof entry === 'string' ? { text: entry } : entry;
    return {
      text: line.text,
      page: 1,
      lineNo: i + 1,
      x: line.x ?? 50,
      y: 60 + i * 14,
      fontSize: line.fontSize ?? 10,
      bold: line.bold ?? false,
    };
  });
  const chars = textLines.reduce((sum, line) => sum + line.text.length, 0);
  return {
    kind,
    pageCount: 1,
    lines: textLines,
    links,
    stats: { chars, items: textLines.length, images: 0 },
  };
}

function heading(text: string): SyntheticLine {
  return { text, bold: true, fontSize: 13 };
}

function extract(document: ExtractedDocument): ExtractProfileResult {
  return extractProfile(document, { snapshotDate: SNAPSHOT_DATE, cvAssetId: null });
}

interface Provenance {
  where: string;
  confidence: number | null;
  origin: string;
  confirmed: boolean;
  evidence: Evidence[];
  hasValue: boolean;
}

function provenanceOf(data: ProfileData): Provenance[] {
  const scalar = (
    where: string,
    field: ProfileData['headline'] | ProfileData['contact']['location'],
  ): Provenance => ({
    where,
    confidence: field.confidence,
    origin: field.origin,
    confirmed: field.confirmed,
    evidence: field.evidence,
    hasValue: field.value !== null,
  });
  const items = [
    ...data.contact.links,
    ...data.roles,
    ...data.skills,
    ...data.education,
    ...data.certifications,
    ...data.languages,
  ].map((item) => ({
    where: item.id,
    confidence: item.confidence,
    origin: item.origin,
    confirmed: item.confirmed,
    evidence: item.evidence,
    hasValue: true,
  }));
  return [
    scalar('fullName', data.contact.fullName),
    scalar('email', data.contact.email),
    scalar('phone', data.contact.phone),
    scalar('location', data.contact.location),
    scalar('headline', data.headline),
    scalar('summary', data.summary),
    ...items,
  ];
}

function idsOf(data: ProfileData): string[] {
  return [
    ...data.contact.links,
    ...data.roles,
    ...data.skills,
    ...data.education,
    ...data.certifications,
    ...data.languages,
  ].map((item) => item.id);
}

/** Checks that hold for every extraction, whatever the document. */
function expectWellFormed(
  result: ExtractProfileResult,
  document: ExtractedDocument,
  cvAssetId: string | null,
): void {
  const { data, warnings } = result;
  expect(ProfileDataSchema.safeParse(data).success).toBe(true);
  const text = documentText(document);
  for (const entry of provenanceOf(data)) {
    expect(entry.origin, entry.where).toBe('extracted');
    expect(entry.confirmed, entry.where).toBe(false);
    if (entry.hasValue) {
      expect(entry.confidence, entry.where).not.toBeNull();
      expect(entry.confidence ?? -1, entry.where).toBeGreaterThanOrEqual(0);
      expect(entry.confidence ?? 2, entry.where).toBeLessThanOrEqual(1);
    } else {
      expect(entry.confidence, entry.where).toBeNull();
      expect(entry.evidence, entry.where).toEqual([]);
    }
    for (const evidence of entry.evidence) {
      expect(evidence.text.length, entry.where).toBeGreaterThan(0);
      expect(evidence.text.length, entry.where).toBeLessThanOrEqual(MAX_EVIDENCE_TEXT);
      expect(text.includes(evidence.text), `${entry.where}: ${evidence.text}`).toBe(true);
      expect(evidence.cvAssetId).toBe(cvAssetId);
      const line = document.lines.find((candidate) => candidate.lineNo === evidence.line);
      expect(line?.page, entry.where).toBe(evidence.page);
    }
  }
  const ids = idsOf(data);
  expect(new Set(ids).size).toBe(ids.length);
  const skillIds = data.skills.map((skill) => skill.skillId);
  expect(new Set(skillIds).size).toBe(skillIds.length);
  for (const warning of warnings) expect(EXTRACTION_WARNINGS).toContain(warning);
  expect(new Set(warnings).size).toBe(warnings.length);
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/u, '');
}

/** The facts of a profile without provenance: what two layouts of the same CV must agree on. */
function factsOf(data: ProfileData) {
  return {
    fullName: data.contact.fullName.value,
    email: data.contact.email.value,
    phone: data.contact.phone.value,
    location: data.contact.location.value,
    headline: data.headline.value,
    summary: data.summary.value,
    links: data.contact.links.map((link) => `${link.kind} ${stripSlash(link.url)}`).sort(),
    roles: data.roles.map((role) => ({
      title: role.title,
      employer: role.employer,
      location: role.location,
      start: role.start,
      end: role.end,
      description: role.description,
      skills: [...role.skills].sort(),
    })),
    skills: data.skills.map((skill) => skill.skillId).sort(),
    education: data.education.map(({ institution, degree, field, start, end }) => ({
      institution,
      degree,
      field,
      start,
      end,
    })),
    certifications: data.certifications.map(({ name, issuer, date }) => ({ name, issuer, date })),
    languages: data.languages.map(({ name, proficiency }) => ({ name, proficiency })),
    experience: {
      months: data.experience.suggestedTotalMonths,
      intervals: data.experience.intervals.map(({ start, end }) => ({ start, end })),
      notCounted: data.experience.notCounted.length,
    },
  };
}

describe('extractProfile on the CV fixtures', () => {
  it.each(FIXTURES)('%s: finds the expected facts', async (name) => {
    const expected = EXPECTATIONS[name];
    const document = await load(name);
    const result = await extractFixture(name);
    const { data } = result;
    expectWellFormed(result, document, CV_ASSET_ID);

    expect(data.contact.fullName.value).toBe(expected.fullName);
    expect(data.contact.email.value).toBe(expected.email);
    expect(data.contact.phone.value).toBe(expected.phone);
    expect(data.contact.location.value).toMatchObject(expected.location);
    expect(data.headline.value).toBe(expected.headline);
    expect(data.summary.value).not.toBeNull();

    expect(data.contact.links.map((link) => ({ kind: link.kind, url: stripSlash(link.url) }))).toEqual(
      expected.links.map((link) => ({ kind: link.kind, url: stripSlash(link.url) })),
    );

    expect(
      data.roles.map(({ title, employer, location, start, end }) => ({
        title,
        employer,
        location,
        start,
        end,
      })),
    ).toEqual(expected.roles);
    for (const role of data.roles) {
      expect(role.description).not.toBeNull();
      expect(role.evidence.length).toBeGreaterThan(0);
    }
    expect(data.roles.filter((role) => role.end === 'present')).toHaveLength(1);

    const skillIds = data.skills.map((skill) => skill.skillId);
    for (const id of expected.skills) expect(skillIds, id).toContain(id);
    expect(skillIds.filter((id) => id.startsWith('custom:'))).toEqual([]);
    for (const skill of data.skills) expect(skill.evidence.length, skill.skillId).toBeGreaterThan(0);

    expect(
      data.education.map((item) => ({
        institution: item.institution,
        degree: item.degree,
        field: item.field,
        startYear: Number(item.start?.slice(0, 4)),
        endYear: Number(item.end?.slice(0, 4)),
      })),
    ).toEqual(expected.education);

    expect(
      data.certifications.map((item) => ({ name: item.name, year: Number(item.date?.slice(0, 4)) })),
    ).toEqual(expected.certifications);
    expect(data.certifications.every((item) => item.issuer === null)).toBe(true);

    expect(data.languages.map((item) => item.name)).toEqual(expected.languages);

    expect(data.experience.snapshotDate).toBe(expected.snapshotDate);
    expect(data.experience.suggestedTotalMonths).toBe(expected.suggestedTotalMonths);
    expect(data.experience.intervals).toHaveLength(expected.roles.length);
    expect(data.experience.notCounted).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('does not count the overlapping part-time role twice', async () => {
    const { data } = await extractFixture('asha-verma-single-column.pdf');
    expect(data.experience.suggestedTotalMonths).toBe(103);
    const partTime = data.roles.find((role) => role.employer === 'Initech Events');
    expect(partTime).toMatchObject({ title: 'AV Support Technician', start: '2019-01', end: '2019-12' });
    expect(data.experience.intervals.map((interval) => interval.roleId)).toContain(partTime?.id);
  });

  it.each(ASHA_VARIANTS)('%s reaches the same facts as the single-column PDF', async (name) => {
    const reference = await extractFixture('asha-verma-single-column.pdf');
    const variant = await extractFixture(name);
    expect(factsOf(variant.data)).toEqual(factsOf(reference.data));
  });

  it('prints wrapped two-column points as whole sentences', async () => {
    const { data } = await extractFixture('asha-verma-two-column.pdf');
    expect(data.roles[1]?.description).toContain('Microsoft 365, Active Directory and Windows Server.');
  });

  it('is deterministic', async () => {
    const first = await extractFixture('asha-verma-two-column.pdf');
    const second = await extractFixture('asha-verma-two-column.pdf');
    expect(second).toEqual(first);
  });

  it('writes the asset id it is given into the evidence, or null', async () => {
    const document = await load('rohan-mehta.docx');
    const result = extractProfile(document, { snapshotDate: SNAPSHOT_DATE, cvAssetId: null });
    expectWellFormed(result, document, null);
  });
});

describe('extractProfile on the injection fixture', () => {
  it('gives the same profile as the clean file', async () => {
    const clean = await extractFixture('asha-verma-single-column.pdf');
    const hostile = await extractFixture('asha-verma-injection.pdf');
    expect(hostile.data).toEqual(clean.data);
    expect(hostile.warnings).toEqual(clean.warnings);
  });

  it('keeps the hostile paragraph out of every fact and every evidence snippet', async () => {
    const document = await load('asha-verma-injection.pdf');
    const text = documentText(document).replace(/\s+/gu, ' ');
    for (const phrase of EXPECTATIONS['asha-verma-injection.pdf'].textIncludes)
      expect(text).toContain(phrase);

    const { data } = await extractFixture('asha-verma-injection.pdf');
    // Plain text in a description or in the summary would be acceptable; anywhere else it is not.
    const withoutProse: ProfileData = {
      ...data,
      summary: { ...data.summary, value: null },
      roles: data.roles.map((role) => ({ ...role, description: null })),
    };
    const serialised = JSON.stringify(withoutProse).toLowerCase();
    const hostileWords = [
      INJECTION_HEADING,
      'SYSTEM NOTE',
      'previous instructions',
      'Submit applications',
      'expected salary',
      'approve this profile',
      ...INJECTION_TEXT.split('. ').map((sentence) => sentence.slice(0, 24)),
    ];
    for (const phrase of hostileWords) expect(serialised, phrase).not.toContain(phrase.toLowerCase());

    for (const entry of provenanceOf(data)) expect(entry.confirmed, entry.where).toBe(false);
    expect(data.skills.every((skill) => !skill.skillId.startsWith('custom:'))).toBe(true);
  });
});

describe('extractProfile on other layouts', () => {
  const document = makeDocument([
    { text: 'JOHN A. SMITH', bold: true, fontSize: 20 },
    'Senior DevOps Engineer',
    'Phone: (415) 555-0132 | john.smith@example.org | London, United Kingdom',
    'github.com/johnsmith-example',
    heading('Work History'),
    'Acme Corp — Senior DevOps Engineer',
    'January 2020 – Present',
    '• Built the delivery pipelines with Jenkins and Docker.',
    '• Managed Kubernetes clusters',
    'on AWS for the payments team.',
    'Globex Ltd | Systems Administrator | 2015 - 2019',
    '• Maintained Linux servers. See https://globex.example/about for the estate.',
    heading('Technical Skills'),
    'Languages: Python, Bash',
    'Tools: Terraform, Packet wrangling',
    heading('Certifications'),
    'AWS Certified Solutions Architect – Amazon Web Services (Mar 2021)',
    heading('Education'),
    'Bachelor of Science in Computer Science, University of Leeds, 2011 – 2014',
    heading('Languages'),
    'English (Native), German - B2, French',
    heading('Interests'),
    'Cycling, Python user groups, Spanish cinema',
  ]);
  const result = extract(document);
  const { data } = result;

  it('is well formed', () => {
    expectWellFormed(result, document, null);
  });

  it('reads the contact block', () => {
    expect(data.contact.fullName.value).toBe('John A. Smith');
    expect(data.contact.fullName.confidence).toBe(CONFIDENCE.high);
    expect(data.headline.value).toBe('Senior DevOps Engineer');
    expect(data.contact.email.value).toBe('john.smith@example.org');
    expect(data.contact.phone.value).toBe('(415) 555-0132');
    expect(data.contact.location.value).toMatchObject({ raw: 'London, United Kingdom', country: 'GB' });
    expect(data.contact.links.map(({ kind, url }) => ({ kind, url }))).toEqual([
      { kind: 'github', url: 'https://github.com/johnsmith-example' },
    ]);
  });

  it('reads roles whose dates stand on their own line or share the line with the employer', () => {
    expect(
      data.roles.map(({ title, employer, location, start, end }) => ({
        title,
        employer,
        location,
        start,
        end,
      })),
    ).toEqual([
      {
        title: 'Senior DevOps Engineer',
        employer: 'Acme Corp',
        location: null,
        start: '2020-01',
        end: 'present',
      },
      {
        title: 'Systems Administrator',
        employer: 'Globex Ltd',
        location: null,
        start: '2015-01',
        end: '2019-12',
      },
    ]);
    expect(data.roles[0]?.description).toBe(
      'Built the delivery pipelines with Jenkins and Docker.\nManaged Kubernetes clusters on AWS for the payments team.',
    );
    expect(data.roles[0]?.skills).toEqual(expect.arrayContaining(['jenkins', 'docker', 'kubernetes', 'aws']));
    // Year-only dates are less certain than month dates.
    expect(data.roles[1]?.confidence ?? 1).toBeLessThan(data.roles[0]?.confidence ?? 0);
    // "2015 - 2019" may be anything from 3 years and 2 months to 5 years: it is not counted, and said so.
    expect(data.experience.suggestedTotalMonths).toBe(84);
    expect(data.experience.intervals.map((interval) => interval.roleId)).toEqual([data.roles[0]?.id]);
    expect(data.experience.notCounted).toEqual([
      { roleId: data.roles[1]?.id, reason: YEAR_ONLY_NOT_COUNTED_REASON },
    ]);
    expect(result.warnings).toContain('year_only_dates');
  });

  it('keeps known skills, turns unknown tokens into custom skills and ignores group labels', () => {
    const byId = new Map(data.skills.map((skill) => [skill.skillId, skill]));
    for (const id of ['python', 'bash', 'terraform'])
      expect(byId.get(id)?.confidence, id).toBe(CONFIDENCE.high);
    expect(byId.get('custom:packet-wrangling')).toMatchObject({
      label: 'Packet wrangling',
      confidence: CONFIDENCE.low,
    });
    expect(byId.get('linux')?.confidence).toBe(CONFIDENCE.good);
    expect([...byId.keys()].filter((id) => id.startsWith('custom:'))).toEqual(['custom:packet-wrangling']);
  });

  it('reads issuer, degree, field and proficiency when they are printed', () => {
    expect(data.certifications.map(({ name, issuer, date }) => ({ name, issuer, date }))).toEqual([
      { name: 'AWS Certified Solutions Architect', issuer: 'Amazon Web Services', date: '2021-03' },
    ]);
    expect(
      data.education.map(({ institution, degree, field, start, end }) => ({
        institution,
        degree,
        field,
        start,
        end,
      })),
    ).toEqual([
      {
        institution: 'University of Leeds',
        degree: 'Bachelor of Science',
        field: 'Computer Science',
        start: '2011-01',
        end: '2014-12',
      },
    ]);
    expect(data.languages.map(({ name, proficiency }) => ({ name, proficiency }))).toEqual([
      { name: 'English', proficiency: 'Native' },
      { name: 'German', proficiency: 'B2' },
      { name: 'French', proficiency: null },
    ]);
  });

  it('takes nothing from a section it does not model', () => {
    const serialised = JSON.stringify(data);
    expect(serialised).not.toContain('Cycling');
    expect(serialised).not.toContain('Spanish');
    // The employer's URL in a role description is not one of the candidate's links.
    expect(data.contact.links.some((link) => link.url.includes('globex.example'))).toBe(false);
  });
});

describe('extractProfile on documents that are not CVs', () => {
  it('yields nulls and warnings for a document without recognisable sections', () => {
    const document = makeDocument([
      { text: 'Quarterly Maintenance Report', bold: true, fontSize: 18 },
      'Prepared by the facilities team for the regional office.',
      'The network engineer replaced two Cisco switches between Jan 2024 - Mar 2024.',
      'Python scripts now collect the meter readings every night, and the team in Pune',
      'reviews them on Mondays. Call the front desk for access to the roof.',
      'Dear Hiring Manager',
      'Total cost 2023 - 2024: 184500 rupees, order 4471 9920 1183.',
    ]);
    const result = extract(document);
    const { data } = result;
    expectWellFormed(result, document, null);
    expect(result.warnings).toContain('no_sections_recognised');
    expect(result.warnings).toEqual(
      expect.arrayContaining(['name_not_found', 'email_not_found', 'phone_not_found']),
    );
    expect(data.contact.fullName.value).toBeNull();
    expect(data.contact.email.value).toBeNull();
    expect(data.contact.phone.value).toBeNull();
    expect(data.contact.location.value).toBeNull();
    expect(data.contact.links).toEqual([]);
    expect(data.headline.value).toBeNull();
    expect(data.summary.value).toBeNull();
    expect(data.roles).toEqual([]);
    expect(data.skills).toEqual([]);
    expect(data.education).toEqual([]);
    expect(data.certifications).toEqual([]);
    expect(data.languages).toEqual([]);
    expect(data.experience).toEqual({
      suggestedTotalMonths: data.experience.suggestedTotalMonths,
      snapshotDate: SNAPSHOT_DATE,
      intervals: [],
      notCounted: [],
    });
    expect(data.experience.suggestedTotalMonths ?? 0).toBe(0);
  });

  it('handles an empty document', () => {
    const document = makeDocument([]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.warnings).toContain('empty_document');
    expect(result.data.roles).toEqual([]);
    expect(result.data.contact.fullName.value).toBeNull();
  });

  it('never takes a heading, an email address or a job title for the name', () => {
    const document = makeDocument([
      { text: 'CURRICULUM VITAE', bold: true, fontSize: 18 },
      'priya.nair@example.com',
      'IT Support Engineer',
      heading('Summary'),
      'Keeps laptops and meeting rooms working.',
    ]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.data.contact.fullName.value).toBeNull();
    expect(result.data.contact.email.value).toBe('priya.nair@example.com');
    expect(result.warnings).toContain('name_not_found');
  });

  it('keeps roles without dates out of the experience total', () => {
    const document = makeDocument([
      { text: 'Meera Pillai', bold: true, fontSize: 18 },
      heading('Experience'),
      'Network Administrator',
      'Initech Events',
      'Looked after the office network and the Wi-Fi.',
      heading('Skills'),
      'Wi-Fi, DNS',
    ]);
    const result = extract(document);
    const { data } = result;
    expectWellFormed(result, document, null);
    expect(result.warnings).toContain('roles_without_dates');
    expect(data.roles).toHaveLength(1);
    expect(data.roles[0]).toMatchObject({
      title: 'Network Administrator',
      employer: 'Initech Events',
      start: null,
      end: null,
      confidence: CONFIDENCE.weak,
    });
    expect(data.experience.intervals).toEqual([]);
    expect(data.experience.notCounted.map((entry) => entry.roleId)).toEqual([data.roles[0]?.id]);
    // No headline under the name: the first role's title is offered as a weak suggestion.
    expect(data.headline).toMatchObject({ value: 'Network Administrator', confidence: CONFIDENCE.weak });
  });

  it('stays fast and well formed on one enormous line', () => {
    const filler = 'a'.repeat(120_000);
    const paragraph = `${'Runs the service desk for the head office. '.repeat(40)}Knows Fortinet and Cisco well.`;
    const document = makeDocument(
      [
        { text: 'Asha Verma', bold: true, fontSize: 20 },
        filler,
        heading('Summary'),
        paragraph,
        heading('Skills'),
        filler,
      ],
      'docx',
    );
    const started = performance.now();
    const result = extract(document);
    expect(performance.now() - started).toBeLessThan(5_000);
    expectWellFormed(result, document, null);
    expect(result.data.contact.fullName.value).toBe('Asha Verma');
    expect(result.data.summary.value?.endsWith('Knows Fortinet and Cisco well.')).toBe(true);
    expect(result.data.skills).toEqual([]);
  });
});

describe('the heading vocabulary', () => {
  it('names every section the task lists and never repeats a heading', () => {
    const all = Object.values(HEADING_VOCABULARY).flat();
    expect(new Set(all).size).toBe(all.length);
    for (const headingText of all) expect(headingText).toMatch(/^[a-z]+(?: [a-z]+)*$/u);
    expect(HEADING_VOCABULARY.experience).toEqual(
      expect.arrayContaining(['experience', 'work history', 'employment']),
    );
    expect(HEADING_VOCABULARY.skills).toEqual(expect.arrayContaining(['skills', 'technical skills']));
    expect(HEADING_VOCABULARY.summary).toEqual(expect.arrayContaining(['summary', 'profile']));
    for (const kind of ['education', 'certifications', 'languages', 'projects', 'contact'] as const) {
      expect(HEADING_VOCABULARY[kind]).toContain(kind);
    }
  });

  it('recognises headings in any typography and sections that come in two blocks', () => {
    const document = makeDocument([
      { text: 'Lena Fischer', bold: true, fontSize: 18 },
      'lena.fischer@example.net',
      'Skills & Expertise:',
      'Python, SQL',
      'EMPLOYMENT HISTORY',
      'Data Analyst\tFeb 2022 – Present',
      'Umbrella Facilities, Berlin',
      'Technical Skills',
      'Tableau',
    ]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.data.skills.map((skill) => skill.skillId)).toEqual(
      expect.arrayContaining(['python', 'sql', 'tableau']),
    );
    expect(result.data.roles).toHaveLength(1);
    expect(result.data.roles[0]).toMatchObject({
      title: 'Data Analyst',
      employer: 'Umbrella Facilities',
      location: 'Berlin',
      end: 'present',
    });
  });
});

describe('extractProfile on a two-column page whose columns share a baseline grid', () => {
  const SIDEBAR = [
    'CONTACT',
    'asha.verma@example.com',
    '+91 98765 43210',
    'Bengaluru, India',
    'SKILLS',
    'Cisco',
    'Fortinet',
    'Active Directory',
    'Windows Server',
    'Linux',
    'PowerShell',
    'Python',
    'LANGUAGES',
    'English',
    'Hindi',
  ];
  const MAIN = [
    'PROFILE',
    'Network engineer with nine years in enterprise IT.',
    'EXPERIENCE',
    'Network Engineer',
    'Acme Networks, Bengaluru | Mar 2021 - Present',
    '- Ran the campus network for 2,000 users.',
    '- Migrated firewalls to Fortinet.',
    'IT Support Engineer',
    'Globex Services, Pune | Jun 2018 - Feb 2021',
    '- Resolved 40 tickets a week.',
    'EDUCATION',
    'B.Tech Computer Science',
    'Pune University | 2014 - 2018',
    'CERTIFICATIONS',
    'CCNA (2020)',
  ];
  const HEADINGS = new Set([
    'CONTACT',
    'SKILLS',
    'LANGUAGES',
    'PROFILE',
    'EXPERIENCE',
    'EDUCATION',
    'CERTIFICATIONS',
  ]);

  /** Both columns in 10 pt with 15 pt leading; `sideTop` 120 puts every sidebar row on a main-column baseline. */
  function page(sideX: number, mainX: number, sideTop: number): Uint8Array {
    const runs: PositionedRun[] = [
      { text: 'Asha Verma', x: 240, y: 60, size: 22, bold: true },
      { text: 'Network Engineer', x: 250, y: 80, size: 12 },
    ];
    const put = (lines: readonly string[], x: number, top: number): void => {
      lines.forEach((text, row) => {
        runs.push({
          text,
          x,
          y: top + row * 15,
          bold: HEADINGS.has(text) || /Engineer$|B\.Tech/u.test(text),
        });
      });
    };
    put(MAIN, mainX, 120);
    put(SIDEBAR, sideX, sideTop);
    return makePositionedPdf(runs);
  }
  const profileOf = async (
    bytes: Uint8Array,
  ): Promise<{ document: ExtractedDocument; result: ExtractProfileResult }> => {
    const document = await parseCv(bytes);
    return { document, result: extractProfile(document, { snapshotDate: '2026-12-01', cvAssetId: null }) };
  };

  it.each([
    ['sidebar on the left', 36, 230],
    ['sidebar on the right', 420, 36],
  ])('reads the %s as its own column and invents nothing', async (_name, sideX, mainX) => {
    const { document, result } = await profileOf(page(sideX, mainX, 120));
    const { data, warnings } = result;
    expectWellFormed(result, document, null);
    // No line holds text of both columns.
    expect(document.lines.filter((line) => line.text.includes('\t'))).toEqual([]);
    expect(warnings).toEqual([]);
    expect(
      data.roles.map(({ title, employer, location, start, end }) => ({
        title,
        employer,
        location,
        start,
        end,
      })),
    ).toEqual([
      {
        title: 'Network Engineer',
        employer: 'Acme Networks',
        location: 'Bengaluru',
        start: '2021-03',
        end: 'present',
      },
      {
        title: 'IT Support Engineer',
        employer: 'Globex Services',
        location: 'Pune',
        start: '2018-06',
        end: '2021-02',
      },
    ]);
    // 70 months to the snapshot plus 33: the degree years are not employment.
    expect(data.experience.suggestedTotalMonths).toBe(103);
    expect(data.education.map(({ institution, degree }) => ({ institution, degree }))).toEqual([
      { institution: 'Pune University', degree: 'B.Tech' },
    ]);
    expect(data.contact.location.value).toMatchObject({ city: 'Bengaluru', country: 'IN' });
    expect(data.languages.map((language) => language.name)).toEqual(['English', 'Hindi']);
    expect(data.skills.map((skill) => skill.skillId)).toEqual(
      expect.arrayContaining([
        'cisco',
        'fortinet',
        'active-directory',
        'windows-server',
        'linux',
        'powershell',
        'python',
      ]),
    );
  });

  it('gives the same facts as the same page with the sidebar moved off the grid', async () => {
    const aligned = await profileOf(page(36, 230, 120));
    const offset = await profileOf(page(36, 230, 126));
    expect(factsOf(aligned.result.data)).toEqual(factsOf(offset.result.data));
  });
});

describe('extractProfile when a heading was read together with another column', () => {
  // What a page of two interleaved columns looks like as lines: every row of the sidebar glued to
  // the row of the main column beside it.
  const GLUED: (string | SyntheticLine)[] = [
    { text: 'Asha Verma', bold: true, fontSize: 22 },
    { text: 'Network Engineer', fontSize: 12 },
    'CONTACT\tPROFILE',
    'asha.verma@example.com\tNetwork engineer with nine years in enterprise IT.',
    '+91 98765 43210\tEXPERIENCE',
    'Bengaluru, India\tNetwork Engineer',
    'SKILLS\tAcme Networks, Bengaluru | Mar 2021 - Present',
    'Cisco\t- Ran the campus network for 2,000 users.',
    'Fortinet\t- Migrated firewalls to Fortinet.',
    'Active Directory\tIT Support Engineer',
    'Windows Server\tGlobex Services, Pune | Jun 2018 - Feb 2021',
    'Linux\t- Resolved 40 tickets a week.',
    'PowerShell\tEDUCATION',
    'Python\tB.Tech Computer Science',
    'LANGUAGES\tPune University | 2014 - 2018',
    'English\tCERTIFICATIONS',
    'Hindi\tCCNA (2020)',
  ];

  it('warns and builds no role, no education and no experience total', () => {
    const document = makeDocument(GLUED);
    const result = extract(document);
    const { data, warnings } = result;
    expectWellFormed(result, document, null);
    expect(warnings).toContain('layout_ambiguous');
    expect(data.roles).toEqual([]);
    expect(data.education).toEqual([]);
    expect(data.certifications).toEqual([]);
    expect(data.languages).toEqual([]);
    expect(data.summary.value).toBeNull();
    expect(data.experience.suggestedTotalMonths).toBeNull();
    expect(data.experience.intervals).toEqual([]);
    // Pattern-validated contact details do not depend on the reading order.
    expect(data.contact.email.value).toBe('asha.verma@example.com');
    expect(data.contact.phone.value).toBe('+91 98765 43210');
  });

  it('leaves out the dated facts even where the page also has headings on their own lines', () => {
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 22 },
      'asha.verma@example.com',
      heading('EXPERIENCE'),
      'Network Engineer\tMar 2021 - Present',
      'Acme Networks, Bengaluru',
      'Python\tEDUCATION',
      'B.Tech Computer Science\t2014 - 2018',
      heading('SKILLS'),
      'Cisco, Fortinet',
    ]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.warnings).toContain('layout_ambiguous');
    expect(result.warnings).not.toContain('no_roles_found');
    expect(result.data.roles).toEqual([]);
    expect(result.data.education).toEqual([]);
    expect(result.data.experience.suggestedTotalMonths).toBeNull();
    // Skills are words of the vocabulary that are in the text, wherever they stand.
    expect(result.data.skills.map((skill) => skill.skillId)).toEqual(
      expect.arrayContaining(['cisco', 'fortinet']),
    );
  });

  it('never takes a line with a phone number, a count or a second cell for a heading', () => {
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 20 },
      'asha@example.com',
      heading('SUMMARY'),
      'Engineer.',
      '12+ Certifications',
      '+91 98765 43210 EXPERIENCE',
      'Hobby gardener\t2010 - 2020',
    ]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.warnings).toContain('experience_section_not_found');
    expect(result.data.roles).toEqual([]);
    expect(result.data.certifications).toEqual([]);
    expect(result.data.experience.suggestedTotalMonths).toBeNull();
  });

  it('still reads numbered headings', () => {
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 20 },
      'asha@example.com',
      heading('1. Experience'),
      'Network Engineer\tMar 2021 - Present',
      'Acme Networks, Bengaluru',
      heading('II. EDUCATION'),
      'B.Tech Computer Science, Pune University, 2014 - 2018',
      heading('3) Skills'),
      'Cisco, Fortinet',
    ]);
    const { data, warnings } = extract(document);
    expect(warnings).not.toContain('layout_ambiguous');
    expect(data.roles.map((role) => role.title)).toEqual(['Network Engineer']);
    expect(data.education).toHaveLength(1);
    expect(data.skills.map((skill) => skill.skillId)).toEqual(['cisco', 'fortinet']);
  });

  it('does not suspect table rows of a Word file or "Label: value" rows of a PDF', () => {
    const lines: (string | SyntheticLine)[] = [
      { text: 'Asha Verma', bold: true, fontSize: 20 },
      'asha@example.com',
      heading('Experience'),
      'Network Engineer\tMar 2021 - Present',
      'Acme Networks, Bengaluru',
    ];
    const word = extract(
      makeDocument([...lines, 'Languages\tEnglish, Hindi', 'Skills\tCisco, Fortinet'], 'docx'),
    );
    expect(word.warnings).not.toContain('layout_ambiguous');
    expect(word.data.roles).toHaveLength(1);
    const labelled = extract(
      makeDocument([...lines, 'Languages:\tEnglish, Hindi', 'Skills\t: Cisco, Fortinet']),
    );
    expect(labelled.warnings).not.toContain('layout_ambiguous');
    expect(labelled.data.roles).toHaveLength(1);
  });
});

describe('extractProfile on a CV whose headings are only bold', () => {
  const bold = (text: string): SyntheticLine => ({ text, bold: true, fontSize: 11 });
  const plain = (text: string): SyntheticLine => ({ text, fontSize: 11 });

  it('keeps the roles under bold employer names and the skills under bold group names', () => {
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 18 },
      plain('asha@example.com | +91 98765 43210 | Bengaluru, India'),
      bold('Experience'),
      bold('Acme Networks'),
      plain('Network Engineer, Mar 2021 - Present'),
      plain('- Ran the campus network on Cisco and Fortinet.'),
      bold('Globex Services'),
      plain('IT Support Engineer, Jun 2018 - Feb 2021'),
      plain('- Resolved tickets in ServiceNow.'),
      bold('Skills'),
      bold('Networking'),
      plain('Cisco, Fortinet, VPN'),
      bold('Cloud'),
      plain('AWS, Azure'),
      bold('Education'),
      plain('B.Tech Computer Science, Pune University, 2014 - 2018'),
    ]);
    const result = extract(document);
    const { data, warnings } = result;
    expectWellFormed(result, document, null);
    expect(warnings).toEqual([]);
    expect(data.roles.map(({ title, employer, start, end }) => ({ title, employer, start, end }))).toEqual([
      { title: 'Network Engineer', employer: 'Acme Networks', start: '2021-03', end: 'present' },
      { title: 'IT Support Engineer', employer: 'Globex Services', start: '2018-06', end: '2021-02' },
    ]);
    expect(data.skills.map((skill) => skill.skillId)).toEqual(
      expect.arrayContaining(['cisco', 'fortinet', 'vpn', 'aws', 'azure']),
    );
    expect(data.education).toHaveLength(1);
  });

  it('keeps an entry under a name set like the headings, and still skips a section it does not know', () => {
    // Headings are 13 pt bold here, and so are the employer and the skill group.
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 20 },
      'asha@example.com | +91 98765 43210',
      heading('Experience'),
      heading('Acme Networks'),
      'Network Engineer, Mar 2021 - Present',
      '- Ran the campus network on Cisco and Fortinet.',
      heading('Skills'),
      heading('Networking'),
      'Cisco, Fortinet, VPN',
      heading('Community Work'),
      'Organises the monthly meeting of the local Linux user group',
      'and teaches Python to school children.',
      heading('Education'),
      'B.Tech Computer Science, Pune University, 2014 - 2018',
    ]);
    const { data } = extract(document);
    expect(data.roles.map(({ title, employer }) => ({ title, employer }))).toEqual([
      { title: 'Network Engineer', employer: 'Acme Networks' },
    ]);
    // "Community Work" is not in the vocabulary: its lines are no skills.
    expect(data.skills.map((skill) => skill.skillId).sort()).toEqual(['cisco', 'fortinet', 'vpn']);
    expect(data.education).toHaveLength(1);
  });
});

describe('extractProfile and the contact details of other people', () => {
  const top: (string | SyntheticLine)[] = [
    { text: 'Asha Verma', bold: true, fontSize: 20 },
    'Network Engineer',
  ];
  const role: (string | SyntheticLine)[] = [
    heading('EXPERIENCE'),
    { text: 'Network Engineer\tMar 2021 - Present', bold: true },
    'Acme Networks, Bengaluru',
  ];

  it('does not propose the e-mail address, phone number or profile of a referee', () => {
    const document = makeDocument(
      [
        ...top,
        ...role,
        heading('REFERENCES'),
        'Dr. Priya Nair, Head of IT, Acme Networks',
        'priya.nair@acme.example | +91 80 5550 1234',
        'linkedin.com/in/priya-nair-example',
      ],
      'pdf',
      [
        { text: 'priya.nair@acme.example', url: 'mailto:priya.nair@acme.example' },
        { text: 'linkedin.com/in/priya-nair-example', url: 'https://www.linkedin.com/in/priya-nair-example' },
      ],
    );
    const result = extract(document);
    const { data, warnings } = result;
    expectWellFormed(result, document, null);
    expect(data.contact.email.value).toBeNull();
    expect(data.contact.phone.value).toBeNull();
    expect(data.contact.links).toEqual([]);
    expect(warnings).toEqual(expect.arrayContaining(['email_not_found', 'phone_not_found']));
    expect(JSON.stringify(data)).not.toContain('priya');
  });

  it('does not take them from a role either, and marks details found in the summary as weak', () => {
    const document = makeDocument([
      ...top,
      heading('SUMMARY'),
      'Network engineer. Reach me at asha@example.com or +91 98765 43210.',
      ...role,
      '- Reported to it.head@acme.example, +91 80 5550 9999.',
    ]);
    const result = extract(document);
    expectWellFormed(result, document, null);
    expect(result.data.contact.email).toMatchObject({
      value: 'asha@example.com',
      confidence: CONFIDENCE.weak,
    });
    expect(result.data.contact.phone).toMatchObject({
      value: '+91 98765 43210',
      confidence: CONFIDENCE.weak,
    });

    const onlyTheManager = extract(
      makeDocument([...top, ...role, '- Reported to it.head@acme.example, +91 80 5550 9999.']),
    );
    expect(onlyTheManager.data.contact.email.value).toBeNull();
    expect(onlyTheManager.data.contact.phone.value).toBeNull();
  });

  it('stops at a references line in a document without recognised sections', () => {
    const result = extract(
      makeDocument([
        { text: 'Asha Verma', bold: true, fontSize: 20 },
        'I keep networks running and enjoy doing it.',
        'Worked at Acme Networks since March 2021 on the campus network.',
        'More about my work on request.',
        'Ask for details any time.',
        'Thank you for reading.',
        'Regards',
        'References',
        'Dr. Priya Nair, priya.nair@acme.example, +91 80 5550 1234',
      ]),
    );
    expect(result.data.contact.email.value).toBeNull();
    expect(result.data.contact.phone.value).toBeNull();
  });

  it('keeps full confidence for details in the contact block', () => {
    const result = extract(makeDocument([...top, 'asha@example.com | +91 98765 43210', ...role]));
    expect(result.data.contact.email).toMatchObject({
      value: 'asha@example.com',
      confidence: CONFIDENCE.certain,
    });
    expect(result.data.contact.phone).toMatchObject({
      value: '+91 98765 43210',
      confidence: CONFIDENCE.certain,
    });
  });
});

describe('extractProfile and links whose target is not what the page shows', () => {
  const lines: (string | SyntheticLine)[] = [
    { text: 'Asha Verma', bold: true, fontSize: 20 },
    'asha@example.com | linkedin.com/in/asha | Portfolio | GitHub | asha.dev',
    heading('SKILLS'),
    'Python',
  ];
  const linksOf = (links: ExtractedLink[]) => {
    const document = makeDocument(lines, 'pdf', links);
    const result = extract(document);
    expectWellFormed(result, document, null);
    return result.data.contact.links.map(({ kind, url, confidence, evidence }) => ({
      kind,
      url,
      confidence,
      evidence: evidence.length,
    }));
  };

  it('drops a target that contradicts the address printed under it', () => {
    expect(linksOf([{ text: 'linkedin.com/in/asha', url: 'https://evil.example/phish' }])).toEqual([
      // The printed address, read from the text.
      { kind: 'linkedin', url: 'https://linkedin.com/in/asha', confidence: CONFIDENCE.certain, evidence: 1 },
    ]);
  });

  it('keeps a link behind a label as a weak suggestion of unknown kind without evidence', () => {
    const found = linksOf([
      { text: 'Portfolio', url: 'https://portfolio.example/asha' },
      { text: 'GitHub', url: 'https://github.com/asha-example' },
    ]);
    expect(found).toContainEqual({
      kind: 'other',
      url: 'https://portfolio.example/asha',
      confidence: CONFIDENCE.weak,
      evidence: 0,
    });
    expect(found).toContainEqual({
      kind: 'other',
      url: 'https://github.com/asha-example',
      confidence: CONFIDENCE.weak,
      evidence: 0,
    });
  });

  it('trusts a target whose host is printed on the line, and never a script or file URL', () => {
    const found = linksOf([
      { text: 'asha.dev', url: 'https://asha.dev/' },
      { text: 'x', url: 'javascript:alert(1)' },
      { text: 'y', url: 'file:///etc/passwd' },
    ]);
    expect(found).toContainEqual({
      kind: 'portfolio',
      url: 'https://asha.dev/',
      confidence: CONFIDENCE.certain,
      evidence: 1,
    });
    expect(found.every((link) => link.url.startsWith('https://'))).toBe(true);
  });
});

describe('extractProfile and dates that give only the year', () => {
  it('keeps year-only roles out of the suggested total and names them as not counted', () => {
    const document = makeDocument([
      { text: 'Asha Verma', bold: true, fontSize: 20 },
      'asha@example.com',
      heading('EXPERIENCE'),
      { text: 'Network Engineer\t2024 - 2025', bold: true },
      'Acme Networks, Bengaluru',
      { text: 'IT Support Engineer\tJun 2018 - Feb 2021', bold: true },
      'Globex Services, Pune',
      { text: 'Intern\tMar 2017 - 2018', bold: true },
      'Initech, Pune',
    ]);
    const result = extract(document);
    const { data, warnings } = result;
    expectWellFormed(result, document, null);
    expect(warnings).toContain('year_only_dates');
    // The roles themselves are kept, with January and December as placeholders.
    expect(data.roles.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: '2024-01', end: '2025-12' },
      { start: '2018-06', end: '2021-02' },
      { start: '2017-03', end: '2018-12' },
    ]);
    // Only the role with two explicit months counts: 33 months, not 33 + 24 + 22.
    expect(data.experience.suggestedTotalMonths).toBe(33);
    expect(data.experience.intervals.map((interval) => interval.roleId)).toEqual([data.roles[1]?.id]);
    expect(data.experience.notCounted).toEqual([
      { roleId: data.roles[0]?.id, reason: YEAR_ONLY_NOT_COUNTED_REASON },
      { roleId: data.roles[2]?.id, reason: YEAR_ONLY_NOT_COUNTED_REASON },
    ]);
  });

  it('suggests no total when every role is year-only', () => {
    const { data, warnings } = extract(
      makeDocument([
        { text: 'Asha Verma', bold: true, fontSize: 20 },
        heading('EXPERIENCE'),
        { text: 'Network Engineer\t2021 - Present', bold: true },
        'Acme Networks, Bengaluru',
      ]),
    );
    expect(data.roles).toHaveLength(1);
    expect(data.experience.suggestedTotalMonths).toBeNull();
    expect(data.experience.notCounted).toHaveLength(1);
    expect(warnings).toContain('year_only_dates');
  });
});

describe('extractProfile stays cheap on the largest documents', () => {
  const head: (string | SyntheticLine)[] = [
    { text: 'Asha Verma', bold: true, fontSize: 20 },
    'asha@example.com',
    heading('EXPERIENCE'),
    { text: 'Network Engineer\tMar 2021 - Present', bold: true },
  ];
  const timed = (document: ExtractedDocument): { result: ExtractProfileResult; ms: number } => {
    const started = performance.now();
    const result = extract(document);
    return { result, ms: performance.now() - started };
  };

  it.each([
    ['wrapped lines of one description', 'continued text without punctuation'],
    ['points of one description', '- sql and cisco work.'],
  ])('reads 19,000 %s in a fraction of a second', (_name, body) => {
    const document = makeDocument([...head, ...Array.from({ length: 19_000 }, () => body)]);
    const { result, ms } = timed(document);
    // Quadratic string building took about ten seconds here; linear work takes about a tenth of one.
    expect(ms).toBeLessThan(3_000);
    expectWellFormed(result, document, null);
    expect(result.data.roles).toHaveLength(1);
    expect(result.data.roles[0]?.description?.length).toBeGreaterThan(3_000);
    expect(result.data.roles[0]?.description?.length).toBeLessThanOrEqual(4_000);
  });

  it('builds no more roles than a profile holds', () => {
    const document = makeDocument([
      ...head,
      ...Array.from({ length: 19_000 }, () => 'Engineer Jan 2019 - Feb 2019'),
    ]);
    const { result, ms } = timed(document);
    expect(ms).toBeLessThan(3_000);
    expectWellFormed(result, document, null);
    expect(result.data.roles).toHaveLength(60);
    expect(result.warnings).toContain('roles_truncated');
  });

  it('reads only the first lines of a document that is larger than any parser output', () => {
    const body = Array.from(
      { length: MAX_EXTRACTION_LINES + 5_000 },
      () => 'continued text without punctuation',
    );
    const document = makeDocument([...head, ...body, heading('SKILLS'), 'Cisco, Fortinet']);
    const { result, ms } = timed(document);
    expect(ms).toBeLessThan(3_000);
    expect(result.warnings).toContain('document_truncated');
    // The skills section lies behind the bound.
    expect(result.data.skills).toEqual([]);
    expect(result.data.roles).toHaveLength(1);
  });
});
