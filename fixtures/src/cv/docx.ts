import { strToU8, zipSync } from 'fflate';
import type { Zippable } from 'fflate';

import type { CvPersona, PersonaSkill } from './persona';
import { formatRoleDates, printedTitle } from './persona';

// Hand-written WordprocessingML packed with fflate. Byte-stable: fixed part order, fixed compression
// level and a fixed modification time.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const EN_DASH = '–';

export const DOCX_MAIN_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
export const DOCM_MAIN_CONTENT_TYPE = 'application/vnd.ms-word.document.macroEnabled.main+xml';

/** Part name -> content, in the order the parts are written. */
export type OpcParts = Map<string, string | Uint8Array>;

export interface CvDocxOptions {
  /** Lay the skills out as a two-column table (area, skills) instead of one paragraph. */
  skillsTable: boolean;
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function run(text: string, bold = false): string {
  return `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function paragraph(inner: string, style?: string): string {
  const properties = style === undefined ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`;
  return `<w:p>${properties}${inner}</w:p>`;
}

/** Bold text on the left, a right-aligned tab stop, then the dates: "Network Engineer<TAB>Mar 2021 – Present". */
function entryParagraph(left: string, right: string): string {
  return (
    '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9026"/></w:tabs></w:pPr>' +
    `${run(left, true)}<w:r><w:tab/></w:r>${run(right)}</w:p>`
  );
}

function hyperlink(relationshipId: string, text: string): string {
  return (
    `<w:hyperlink r:id="${relationshipId}" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>` +
    `<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:hyperlink>`
  );
}

function tableCell(text: string, bold = false): string {
  return `<w:tc><w:tcPr><w:tcW w:w="4513" w:type="dxa"/></w:tcPr>${paragraph(run(text, bold))}</w:tc>`;
}

function skillsTable(skills: readonly PersonaSkill[]): string {
  const groups = new Map<string, string[]>();
  for (const skill of skills) groups.set(skill.group, [...(groups.get(skill.group) ?? []), skill.label]);
  const rows = [...groups].map(
    ([group, labels]) => `<w:tr>${tableCell(group)}${tableCell(labels.join(', '))}</w:tr>`,
  );
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4513"/><w:gridCol w:w="4513"/></w:tblGrid>' +
    `<w:tr>${tableCell('Area', true)}${tableCell('Tools and technologies', true)}</w:tr>` +
    `${rows.join('')}</w:tbl>`
  );
}

const LINK_LABEL = { linkedin: 'LinkedIn', portfolio: 'Portfolio' } as const;

function documentBody(persona: CvPersona, options: CvDocxOptions, linkIds: readonly string[]): string {
  const blocks: string[] = [
    paragraph(run(persona.fullName), 'Title'),
    paragraph(run(persona.headline)),
    paragraph(run([persona.email, persona.phone, persona.location.raw].join(' | '))),
  ];
  persona.links.forEach((link, index) => {
    // The portfolio link shows only its host: the address itself lives in the relationship part.
    const shown = link.kind === 'portfolio' ? new URL(link.url).host : link.url;
    blocks.push(paragraph(run(`${LINK_LABEL[link.kind]}: `) + hyperlink(linkIds[index] ?? '', shown)));
  });

  blocks.push(paragraph(run('SUMMARY'), 'Heading1'), paragraph(run(persona.summary)));

  blocks.push(paragraph(run('EXPERIENCE'), 'Heading1'));
  for (const role of persona.roles) {
    blocks.push(
      entryParagraph(printedTitle(role), formatRoleDates(role, EN_DASH)),
      paragraph(run(`${role.employer}, ${role.location}`)),
      ...role.bullets.map((bullet) => paragraph(run(bullet), 'ListBullet')),
    );
  }

  blocks.push(paragraph(run('EDUCATION'), 'Heading1'));
  for (const item of persona.education) {
    blocks.push(
      entryParagraph(`${item.degree} ${item.field}`, `${item.startYear} ${EN_DASH} ${item.endYear}`),
      paragraph(run(item.institution)),
    );
  }

  blocks.push(paragraph(run('CERTIFICATIONS'), 'Heading1'));
  for (const item of persona.certifications) blocks.push(paragraph(run(`${item.name} (${item.year})`)));

  blocks.push(paragraph(run('SKILLS'), 'Heading1'));
  blocks.push(
    options.skillsTable
      ? skillsTable(persona.skills)
      : paragraph(run(persona.skills.map((skill) => skill.label).join(', '))),
  );

  blocks.push(paragraph(run('LANGUAGES'), 'Heading1'), paragraph(run(persona.languages.join(', '))));

  blocks.push(
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>' +
      '</w:sectPr>',
  );
  return blocks.join('');
}

const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>' +
  '<w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:before="240" w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:ind w:left="360"/></w:pPr></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
  '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  '</w:styles>';

/** The parts of the CV as a Word document. Hostile generators change single parts before packing. */
export function cvDocxParts(persona: CvPersona, options: CvDocxOptions): OpcParts {
  const linkIds = persona.links.map((_, index) => `rId${index + 2}`);
  const linkRelationships = persona.links
    .map(
      (link, index) =>
        `<Relationship Id="${linkIds[index] ?? ''}" Type="${R}/hyperlink" Target="${escapeXml(link.url)}" TargetMode="External"/>`,
    )
    .join('');

  return new Map<string, string | Uint8Array>([
    // [Content_Types].xml comes first, as Word writes it.
    [
      '[Content_Types].xml',
      XML_DECLARATION +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${DOCX_MAIN_CONTENT_TYPE}"/>` +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>',
    ],
    [
      '_rels/.rels',
      XML_DECLARATION +
        `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">` +
        `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>` +
        '</Relationships>',
    ],
    [
      'word/document.xml',
      XML_DECLARATION +
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${documentBody(persona, options, linkIds)}</w:body></w:document>`,
    ],
    [
      'word/_rels/document.xml.rels',
      XML_DECLARATION +
        `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">` +
        `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>` +
        `${linkRelationships}</Relationships>`,
    ],
    ['word/styles.xml', XML_DECLARATION + STYLES],
  ]);
}

/** Replaces the content of an existing text part and fails loudly when the part or the text is missing. */
export function replaceInPart(parts: OpcParts, name: string, search: string, replacement: string): void {
  const current = parts.get(name);
  if (typeof current !== 'string' || !current.includes(search)) {
    throw new Error(`cannot patch ${name}: text not found`);
  }
  parts.set(name, current.replace(search, replacement));
}

export function packOpc(parts: OpcParts): Uint8Array {
  // fflate writes DOS timestamps with the local-time getters, so the date is built from local parts,
  // at pack time: a UTC instant (or a module-level constant created under another TZ) would make the
  // bytes depend on the machine's time zone.
  const options = { level: 9 as const, mtime: new Date(2026, 0, 1, 0, 0, 0) };
  const files: Zippable = {};
  for (const [name, data] of parts) files[name] = [typeof data === 'string' ? strToU8(data) : data, options];
  return zipSync(files);
}

export function makeCvDocx(persona: CvPersona, options: CvDocxOptions): Uint8Array {
  return packOpc(cvDocxParts(persona, options));
}
