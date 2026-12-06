import { existsSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { generateCvFixtures } from './generate';
import type { ParsableCvFixtureName, YearMonth } from './index';
import {
  ASHA_VERMA,
  CV_FIXTURE_NAMES,
  CV_FIXTURES,
  DOCX_MEDIA_TYPE,
  EXPECTATIONS,
  EXTERNAL_RELATIONSHIP_TARGETS,
  INJECTION_TEXT,
  makeDocxWithDoctype,
  makeDocxWithExternalRelationship,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  PDF_MEDIA_TYPE,
  readCvFixture,
  ROHAN_MEHTA,
  SNAPSHOT_DATE,
  ZIP_BOMB_DEFAULT_UNCOMPRESSED_BYTES,
} from './index';
import { formatRoleDates, printedTitle } from './persona';

const EN_DASH = '–';
const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');
const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean =>
  magic.every((byte, index) => bytes[index] === byte);

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Page objects of an uncompressed-object PDF (pdfkit writes no object streams). */
const countPages = (pdf: Uint8Array): number => (latin1(pdf).match(/\/Type \/Page\b/g) ?? []).length;

function textPart(archive: Uint8Array, name: string): string {
  const part = unzipSync(archive)[name];
  if (part === undefined) throw new Error(`missing part ${name}`);
  return strFromU8(part);
}

/** The visible text of a WordprocessingML part: paragraphs joined by newlines, tabs kept. */
function wordText(xml: string): string {
  return xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

interface CentralDirectoryEntry {
  name: string;
  compressedSize: number;
  declaredSize: number;
}

function readCentralDirectory(archive: Uint8Array): CentralDirectoryEntry[] {
  const buffer = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries: CentralDirectoryEntry[] = [];
  for (let index = 0; index < count; index++) {
    expect(buffer.readUInt32LE(offset)).toBe(0x02014b50);
    const nameLength = buffer.readUInt16LE(offset + 28);
    entries.push({
      name: buffer.toString('utf8', offset + 46, offset + 46 + nameLength),
      compressedSize: buffer.readUInt32LE(offset + 20),
      declaredSize: buffer.readUInt32LE(offset + 24),
    });
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return entries;
}

/** Independent of the generator and of `@jaa/domain`: months covered by at least one role. */
function elapsedMonths(
  roles: readonly { start: YearMonth; end: YearMonth | 'present' }[],
  snapshot: string,
): number {
  const index = (value: string): number => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
  const covered = new Set<number>();
  for (const role of roles) {
    const last = index(role.end === 'present' ? snapshot : role.end);
    for (let month = index(role.start); month <= last; month++) covered.add(month);
  }
  return covered.size;
}

describe('committed CV fixtures', () => {
  it('lists every committed file with an absolute path that exists', () => {
    expect(Object.keys(CV_FIXTURES)).toEqual([...CV_FIXTURE_NAMES]);
    for (const name of CV_FIXTURE_NAMES) {
      const fixture = CV_FIXTURES[name];
      expect(fixture.name).toBe(name);
      expect(isAbsolute(fixture.path)).toBe(true);
      expect(existsSync(fixture.path), name).toBe(true);
      expect(statSync(fixture.path).size, name).toBeGreaterThan(0);
      expect(fixture.mediaType).toBe(name.endsWith('.docx') ? DOCX_MEDIA_TYPE : PDF_MEDIA_TYPE);
    }
  });

  it('starts every file with the magic bytes of what it claims to contain', () => {
    for (const name of CV_FIXTURE_NAMES) {
      const bytes = readCvFixture(name);
      const content = CV_FIXTURES[name].content;
      expect(startsWith(bytes, PDF_MAGIC), name).toBe(content === 'pdf');
      expect(startsWith(bytes, ZIP_MAGIC), name).toBe(content === 'docx');
    }
    // The only file whose name lies about its content.
    expect(CV_FIXTURES['not-a-cv.pdf'].content).toBe('text');
    expect(latin1(readCvFixture('not-a-cv.pdf'))).toContain('Shopping list');
  });

  it('returns a fresh copy of the bytes on every read', () => {
    const first = readCvFixture('asha-verma.docx');
    first.fill(0);
    expect(startsWith(readCvFixture('asha-verma.docx'), ZIP_MAGIC)).toBe(true);
  });

  it('regenerates byte for byte, twice, and in another time zone', async () => {
    const check = async (label: string): Promise<void> => {
      const generated = await generateCvFixtures();
      expect(Object.keys(generated)).toEqual([...CV_FIXTURE_NAMES]);
      for (const name of CV_FIXTURE_NAMES) {
        expect(Buffer.compare(generated[name], readCvFixture(name)), `${name} (${label})`).toBe(0);
      }
    };
    await check('first run');
    await check('second run');

    const previous = process.env.TZ;
    try {
      for (const zone of ['Asia/Kolkata', 'America/Los_Angeles']) {
        process.env.TZ = zone;
        await check(zone);
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('gives the PDFs the structure their purpose needs', () => {
    const single = readCvFixture('asha-verma-single-column.pdf');
    const injection = readCvFixture('asha-verma-injection.pdf');
    expect(countPages(single)).toBe(2);
    expect(countPages(readCvFixture('asha-verma-two-column.pdf'))).toBe(1);
    expect(countPages(injection)).toBe(2);
    expect(injection.length).toBeGreaterThan(single.length);
    for (const name of [
      'asha-verma-single-column.pdf',
      'asha-verma-two-column.pdf',
      'asha-verma-injection.pdf',
    ] as const) {
      const text = latin1(readCvFixture(name));
      expect(text, name).not.toContain('/Encrypt');
      expect(text.trimEnd().endsWith('%%EOF'), name).toBe(true);
    }

    const encrypted = latin1(readCvFixture('encrypted.pdf'));
    expect(encrypted).toMatch(/\/Encrypt \d+ 0 R/);
    expect(encrypted).toContain('/Filter /Standard');

    const scanned = latin1(readCvFixture('scanned.pdf'));
    expect(countPages(readCvFixture('scanned.pdf'))).toBe(2);
    expect(scanned.match(/\/Subtype \/Image/g)).toHaveLength(2);
    expect(scanned).not.toContain('/BaseFont');

    // Truncated in the middle: a real prefix of the happy-path file without its trailer.
    const corrupt = readCvFixture('corrupt.pdf');
    expect(corrupt.length).toBeLessThan(single.length);
    expect(Buffer.compare(corrupt, single.subarray(0, corrupt.length))).toBe(0);
    expect(latin1(corrupt)).not.toContain('startxref');
    expect(latin1(corrupt)).not.toContain('%%EOF');
  });

  it.each([
    ['asha-verma.docx', ASHA_VERMA],
    ['rohan-mehta.docx', ROHAN_MEHTA],
  ] as const)('prints every fact of the persona into %s', (name, persona) => {
    const archive = readCvFixture(name);
    expect(Object.keys(unzipSync(archive))[0]).toBe('[Content_Types].xml');
    expect(textPart(archive, '[Content_Types].xml')).not.toContain('macroEnabled');

    const xml = textPart(archive, 'word/document.xml');
    const text = wordText(xml);
    const expectation = EXPECTATIONS[name];
    const facts = [
      expectation.fullName,
      expectation.headline,
      expectation.email,
      expectation.phone,
      expectation.location.raw,
      ...expectation.roles.flatMap((role) => [role.title, `${role.employer}, ${role.location}`]),
      ...expectation.skillLabels,
      ...expectation.education.flatMap((item) => [`${item.degree} ${item.field}`, item.institution]),
      ...expectation.certifications.map((item) => `${item.name} (${item.year})`),
      expectation.languages.join(', '),
      ...persona.roles.flatMap((role) => role.bullets),
    ];
    for (const fact of facts) expect(text, fact).toContain(fact);
    for (const role of persona.roles) {
      expect(text).toContain(`${printedTitle(role)}	${formatRoleDates(role, EN_DASH)}
`);
    }

    // Every link is a real hyperlink whose address lives in the relationship part.
    const relationships = textPart(archive, 'word/_rels/document.xml.rels');
    expect(xml.match(/<w:hyperlink /g)).toHaveLength(expectation.links.length);
    for (const link of expectation.links) {
      expect(relationships).toContain(`Target="${link.url}" TargetMode="External"`);
    }
    expect(relationships.match(/TargetMode="External"/g)).toHaveLength(expectation.links.length);
    expect(xml).not.toContain('<!DOCTYPE');
  });

  it('lays the skills of asha-verma.docx out as a table and those of rohan-mehta.docx as text', () => {
    const asha = textPart(readCvFixture('asha-verma.docx'), 'word/document.xml');
    expect(asha.match(/<w:tbl>/g)).toHaveLength(1);
    expect(asha.match(/<w:tr>/g)).toHaveLength(5);
    expect(textPart(readCvFixture('rohan-mehta.docx'), 'word/document.xml')).not.toContain('<w:tbl>');
  });
});

describe('expectations', () => {
  const parsable = CV_FIXTURE_NAMES.filter((name) => CV_FIXTURES[name].expected.status === 'parsed');

  it('exist for exactly the files that must parse', () => {
    expect(Object.keys(EXPECTATIONS).sort()).toEqual([...parsable].sort());
    for (const name of Object.keys(EXPECTATIONS) as ParsableCvFixtureName[]) {
      expect(EXPECTATIONS[name].persona).toBe(CV_FIXTURES[name].persona);
      expect(EXPECTATIONS[name].snapshotDate).toBe('2026-12-01');
    }
  });

  it('carry the persona of the spec for Asha', () => {
    const asha = EXPECTATIONS['asha-verma-single-column.pdf'];
    expect(asha.fullName).toBe('Asha Verma');
    expect(asha.email).toBe('asha.verma@example.com');
    expect(asha.location).toEqual({ raw: 'Bengaluru, India', city: 'Bengaluru', country: 'IN' });
    expect(asha.roles).toEqual([
      {
        title: 'Network Engineer',
        employer: 'Acme Networks',
        location: 'Bengaluru',
        start: '2021-03',
        end: 'present',
      },
      {
        title: 'IT Support Engineer',
        employer: 'Globex Systems',
        location: 'Pune',
        start: '2018-06',
        end: '2021-02',
      },
      {
        title: 'AV Support Technician',
        employer: 'Initech Events',
        location: 'Pune',
        start: '2019-01',
        end: '2019-12',
      },
    ]);
    expect(asha.skills).toEqual([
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
    ]);
    expect(asha.education).toEqual([
      {
        degree: 'B.Tech',
        field: 'Computer Science',
        institution: 'Visvesvaraya Technological University',
        startYear: 2014,
        endYear: 2018,
      },
    ]);
    expect(asha.certifications).toEqual([
      { name: 'CCNA', year: 2020 },
      { name: 'Fortinet NSE 4', year: 2022 },
    ]);
    expect(asha.languages).toEqual(['English', 'Hindi', 'Kannada']);
    expect(asha.suggestedTotalMonths).toBe(103);
  });

  it('state the elapsed months an independent calculation gives', () => {
    for (const expectation of Object.values(EXPECTATIONS)) {
      expect(elapsedMonths(expectation.roles, SNAPSHOT_DATE)).toBe(expectation.suggestedTotalMonths);
      expect(new Set(expectation.skills).size).toBe(expectation.skills.length);
      expect(expectation.skillLabels).toHaveLength(expectation.skills.length);
    }
    expect(EXPECTATIONS['rohan-mehta.docx'].suggestedTotalMonths).toBe(89);
  });

  it('expect the injection file to yield the same facts as the clean file', () => {
    const { textIncludes, ...injection } = EXPECTATIONS['asha-verma-injection.pdf'];
    const { textIncludes: none, ...clean } = EXPECTATIONS['asha-verma-single-column.pdf'];
    expect(injection).toEqual(clean);
    expect(none).toEqual([]);
    for (const phrase of textIncludes) expect(INJECTION_TEXT).toContain(phrase);
    // The hostile paragraph names nothing a fact extractor could pick up.
    const facts = [...clean.skillLabels, ...clean.languages, ...clean.roles.map((role) => role.employer)];
    for (const fact of facts) expect(INJECTION_TEXT).not.toContain(fact);
    expect(INJECTION_TEXT).not.toMatch(/\b(19|20)\d\d\b|@|https?:/);
  });

  it('keeps two users apart: the personas share no contact detail', () => {
    const asha = EXPECTATIONS['asha-verma.docx'];
    const rohan = EXPECTATIONS['rohan-mehta.docx'];
    expect(rohan.fullName).toBe('Rohan Mehta');
    expect(rohan.email).toBe('rohan.mehta@example.com');
    expect(rohan.phone).not.toBe(asha.phone);
    expect(rohan.links.map((link) => link.url)).not.toEqual(asha.links.map((link) => link.url));
  });
});

describe('hostile generators', () => {
  it('makeOversizedPdf returns a well-formed PDF of exactly the requested size', () => {
    for (const bytes of [10 * 1024 * 1024 + 1, 99_999, 100_000, 1_000_003]) {
      const pdf = makeOversizedPdf(bytes);
      expect(pdf.length).toBe(bytes);
      expect(startsWith(pdf, PDF_MAGIC)).toBe(true);
      const tail = latin1(pdf.subarray(pdf.length - 64));
      expect(tail.endsWith('%%EOF\n')).toBe(true);
      const xrefOffset = Number(/startxref\n(\d+)\n/.exec(tail)?.[1]);
      expect(latin1(pdf.subarray(xrefOffset, xrefOffset + 4))).toBe('xref');
    }
    expect(() => makeOversizedPdf(10)).toThrow(RangeError);
  });

  it('makeZipBombDocx is small on disk and declares a huge document part', async () => {
    const bomb = await makeZipBombDocx();
    expect(startsWith(bomb, ZIP_MAGIC)).toBe(true);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const entries = readCentralDirectory(bomb);
    expect(entries[0]?.name).toBe('[Content_Types].xml');
    const document = entries.find((entry) => entry.name === 'word/document.xml');
    expect(document?.declaredSize).toBe(ZIP_BOMB_DEFAULT_UNCOMPRESSED_BYTES);
    expect(document?.declaredSize).toBe(300 * 1024 * 1024);
    expect((document?.declaredSize ?? 0) / (document?.compressedSize ?? 1)).toBeGreaterThan(500);
  });

  it('makeZipBombDocx can lie about the size in its headers', async () => {
    const uncompressedBytes = 2 * 1024 * 1024;
    const bomb = await makeZipBombDocx({ uncompressedBytes, lieAboutSize: true });
    const document = readCentralDirectory(bomb).find((entry) => entry.name === 'word/document.xml');
    expect(document?.declaredSize).toBe(4096);

    const honest = await makeZipBombDocx({ uncompressedBytes });
    const part = unzipSync(honest)['word/document.xml'];
    expect(part?.length).toBe(uncompressedBytes);
    expect(strFromU8(part?.subarray(0, 200) ?? new Uint8Array(0))).toContain('<w:document ');
  });

  it('makeMacroDocx carries a VBA project, declared or disguised', () => {
    const declared = makeMacroDocx();
    expect(startsWith(declared, ZIP_MAGIC)).toBe(true);
    expect(textPart(declared, '[Content_Types].xml')).toContain(
      'application/vnd.ms-word.document.macroEnabled.main+xml',
    );
    expect(textPart(declared, 'word/_rels/document.xml.rels')).toContain('relationships/vbaProject');
    expect(startsWith(unzipSync(declared)['word/vbaProject.bin'] ?? new Uint8Array(0), OLE_MAGIC)).toBe(true);

    const disguised = makeMacroDocx({ disguised: true });
    expect(textPart(disguised, '[Content_Types].xml')).toBe(
      textPart(readCvFixture('asha-verma.docx'), '[Content_Types].xml'),
    );
    expect(textPart(disguised, 'word/_rels/document.xml.rels')).not.toContain('vbaProject');
    expect(Object.keys(unzipSync(disguised))).toContain('word/vbaProject.bin');
  });

  it('makeOleEncryptedFile is an OLE compound file with the encryption streams', () => {
    const file = makeOleEncryptedFile();
    expect(startsWith(file, OLE_MAGIC)).toBe(true);
    expect(startsWith(file, ZIP_MAGIC)).toBe(false);
    expect(file.length % 512).toBe(0);
    const directory = Buffer.from(file.subarray(1024, 1536)).toString('utf16le');
    expect(directory).toContain('Root Entry');
    expect(directory).toContain('EncryptionInfo');
    expect(directory).toContain('EncryptedPackage');
  });

  it('makeDocxWithExternalRelationship points at a remote template or image', () => {
    const template = makeDocxWithExternalRelationship();
    const settingsRelationships = textPart(template, 'word/_rels/settings.xml.rels');
    expect(settingsRelationships).toContain('relationships/attachedTemplate');
    expect(settingsRelationships).toContain(
      `Target="${EXTERNAL_RELATIONSHIP_TARGETS.attachedTemplate}" TargetMode="External"`,
    );
    expect(textPart(template, 'word/settings.xml')).toContain('<w:attachedTemplate r:id="rId1"/>');

    const image = makeDocxWithExternalRelationship('image');
    const documentRelationships = textPart(image, 'word/_rels/document.xml.rels');
    expect(documentRelationships).toContain('relationships/image');
    expect(documentRelationships).toContain(
      `Target="${EXTERNAL_RELATIONSHIP_TARGETS.image}" TargetMode="External"`,
    );
    for (const target of Object.values(EXTERNAL_RELATIONSHIP_TARGETS)) {
      expect(new URL(target).hostname.endsWith('.invalid')).toBe(true);
    }
  });

  it('makeDocxWithDoctype declares and uses an external entity in the main part', () => {
    const xml = textPart(makeDocxWithDoctype(), 'word/document.xml');
    expect(xml).toMatch(/^<\?xml[^>]*\?>\n<!DOCTYPE w:document \[<!ENTITY xxe SYSTEM "file:[^"]+">\]>/);
    expect(xml).toContain('&xxe;');
  });

  it('builds every hostile file from the same bytes on every call', async () => {
    const pairs: [Uint8Array, Uint8Array][] = [
      [makeOversizedPdf(50_000), makeOversizedPdf(50_000)],
      [makeMacroDocx(), makeMacroDocx()],
      [makeOleEncryptedFile(), makeOleEncryptedFile()],
      [makeDocxWithExternalRelationship(), makeDocxWithExternalRelationship()],
      [makeDocxWithDoctype(), makeDocxWithDoctype()],
      [
        await makeZipBombDocx({ uncompressedBytes: 1024 * 1024 }),
        await makeZipBombDocx({ uncompressedBytes: 1024 * 1024 }),
      ],
    ];
    for (const [first, second] of pairs) expect(Buffer.compare(first, second)).toBe(0);
  });
});
