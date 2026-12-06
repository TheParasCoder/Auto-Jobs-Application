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
import { documentText } from '../text';
import type { ExtractedDocument, TextLine } from '../types';

import type { ExtractProfileResult } from './index';
import { CONFIDENCE, EXTRACTION_WARNINGS, extractProfile, HEADING_VOCABULARY } from './index';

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
    links: [],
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
    expect(data.experience.suggestedTotalMonths).toBe(60 + 84);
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
