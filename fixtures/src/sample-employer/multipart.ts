/** A minimal `multipart/form-data` reader for the careers form (text fields and one small file). */

export interface FormFile {
  readonly filename: string;
  readonly bytes: Buffer;
}

export interface ParsedForm {
  readonly fields: ReadonlyMap<string, readonly string[]>;
  readonly files: ReadonlyMap<string, FormFile>;
}

const MAX_PARTS = 100;
const CRLF_CRLF = Buffer.from('\r\n\r\n');

function boundaryOf(contentType: string): string | null {
  const match = /;\s*boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

function dispositionParam(header: string, name: string): string | null {
  const match = new RegExp(`;\\s*${name}="([^"]*)"`, 'i').exec(header);
  return match?.[1] ?? null;
}

function add(map: Map<string, string[]>, name: string, value: string): void {
  const list = map.get(name);
  if (list) list.push(value);
  else map.set(name, [value]);
}

/** `null` when the body is not well-formed multipart data. */
export function parseMultipart(contentType: string, body: Buffer): ParsedForm | null {
  const boundary = boundaryOf(contentType);
  if (boundary === null) return null;
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = new Map<string, string[]>();
  const files = new Map<string, FormFile>();

  let position = body.indexOf(delimiter);
  if (position === -1) return null;
  for (let parts = 0; parts <= MAX_PARTS; parts += 1) {
    position += delimiter.length;
    // `--` after the delimiter closes the body.
    if (body[position] === 0x2d && body[position + 1] === 0x2d) return { fields, files };
    if (body[position] !== 0x0d || body[position + 1] !== 0x0a) return null;
    position += 2;

    const headerEnd = body.indexOf(CRLF_CRLF, position);
    const next = body.indexOf(delimiter, position);
    if (headerEnd === -1 || next === -1 || headerEnd > next) return null;

    const headers = body.subarray(position, headerEnd).toString('utf8');
    const disposition = /^content-disposition:\s*form-data(.*)$/im.exec(headers)?.[1];
    const name = disposition === undefined ? null : dispositionParam(disposition, 'name');
    if (disposition === undefined || name === null) return null;

    // The part's content ends before the CRLF that precedes the next delimiter.
    const content = body.subarray(
      headerEnd + CRLF_CRLF.length,
      Math.max(headerEnd + CRLF_CRLF.length, next - 2),
    );
    const filename = dispositionParam(disposition, 'filename');
    if (filename === null) add(fields, name, content.toString('utf8'));
    else if (filename !== '' || content.length > 0)
      files.set(name, { filename, bytes: Buffer.from(content) });
    position = next;
  }
  return null;
}

export function parseUrlEncoded(body: Buffer): ParsedForm {
  const fields = new Map<string, string[]>();
  for (const [name, value] of new URLSearchParams(body.toString('utf8'))) add(fields, name, value);
  return { fields, files: new Map() };
}
