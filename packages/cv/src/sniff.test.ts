import {
  CV_FIXTURE_NAMES,
  CV_FIXTURES,
  makeMacroDocx,
  makeOleEncryptedFile,
  readCvFixture,
} from '@jaa/fixtures/cv';
import { describe, expect, it } from 'vitest';

import { isEncryptedOfficeFile, sniffFileType } from './sniff';

const ascii = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'latin1'));

describe('sniffFileType', () => {
  it.each(CV_FIXTURE_NAMES)('tells what %s really is, whatever its name says', (name) => {
    const expected = { pdf: 'pdf', docx: 'docx', text: 'unknown' }[CV_FIXTURES[name].content];
    expect(sniffFileType(readCvFixture(name))).toBe(expected);
  });

  it('accepts a PDF header only at offset 0 and only for versions 1.x and 2.x', () => {
    expect(sniffFileType(ascii('%PDF-1.7\n'))).toBe('pdf');
    expect(sniffFileType(ascii('%PDF-2.0\n'))).toBe('pdf');
    expect(sniffFileType(ascii('%PDF-9.9\n'))).toBe('unknown');
    expect(sniffFileType(ascii('junk junk junk %PDF-1.7\n'))).toBe('unknown');
    expect(sniffFileType(ascii('\xef\xbb\xbf%PDF-1.7\n'))).toBe('unknown');
  });

  it('refuses everything that is neither a PDF nor a Word package', () => {
    expect(sniffFileType(new Uint8Array())).toBe('unknown');
    expect(sniffFileType(ascii('%PD'))).toBe('unknown');
    expect(sniffFileType(ascii('\x89PNG\r\n\x1a\n'))).toBe('unknown');
    expect(sniffFileType(ascii('{\\rtf1\\ansi}'))).toBe('unknown');
    expect(sniffFileType(ascii('<html><body>CV</body></html>'))).toBe('unknown');
    // An empty archive, and an archive that is not an Office package.
    expect(sniffFileType(ascii('PK\x05\x06' + '\0'.repeat(18)))).toBe('unknown');
    expect(sniffFileType(ascii('PK\x03\x04' + '\0'.repeat(26) + 'xl/workbook.xml [Content_Types].xml'))).toBe(
      'unknown',
    );
  });

  it('reports a macro-enabled package as a Word package: the scan refuses it, not the sniffer', () => {
    expect(sniffFileType(makeMacroDocx())).toBe('docx');
  });

  it('classifies compound files without parsing them', () => {
    const encrypted = makeOleEncryptedFile();
    expect(sniffFileType(encrypted)).toBe('ole');
    expect(isEncryptedOfficeFile(encrypted)).toBe(true);
    const legacy = new Uint8Array(512);
    legacy.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(sniffFileType(legacy)).toBe('ole');
    expect(isEncryptedOfficeFile(legacy)).toBe(false);
    expect(isEncryptedOfficeFile(readCvFixture('asha-verma.docx'))).toBe(false);
  });
});
