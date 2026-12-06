import { crc32, createDeflateRaw, deflateRawSync } from 'node:zlib';

// A hand-rolled ZIP writer for hostile archives that a normal ZIP library refuses to produce: huge,
// highly compressible entries that are never held in memory, and size fields that lie. Only used for
// files generated at test time, so node:zlib is fine here (nothing it writes is committed).

export interface RawZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate */
  method: 0 | 8;
  /** Bytes as stored in the archive (already deflated when method is 8). */
  data: Uint8Array;
  crc: number;
  /** The real uncompressed size. */
  size: number;
  /** What the headers claim the uncompressed size is. Defaults to the truth. */
  declaredSize?: number;
}

export function rawZipEntry(name: string, content: string | Uint8Array): RawZipEntry {
  const raw = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  return {
    name,
    method: 8,
    data: deflateRawSync(raw, { level: 9 }),
    crc: crc32(raw) >>> 0,
    size: raw.length,
  };
}

/** Deflates `total` bytes (prefix, then spaces, then suffix) without ever holding them in memory. */
export async function deflateFilledEntry(
  name: string,
  total: number,
  prefix: string,
  suffix: string,
): Promise<RawZipEntry> {
  const head = Buffer.from(prefix, 'utf8');
  const tail = Buffer.from(suffix, 'utf8');
  if (total < head.length + tail.length) throw new RangeError('total is smaller than prefix + suffix');
  const block = Buffer.alloc(1 << 20, 0x20);
  const deflater = createDeflateRaw({ level: 9 });
  const out: Buffer[] = [];
  deflater.on('data', (chunk: Buffer) => out.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    deflater.on('end', resolve);
    deflater.on('error', reject);
  });
  let crc = 0;
  const write = async (chunk: Buffer): Promise<void> => {
    crc = crc32(chunk, crc);
    if (!deflater.write(chunk)) await new Promise<void>((resolve) => deflater.once('drain', resolve));
  };
  await write(head);
  let left = total - head.length - tail.length;
  while (left > 0) {
    const length = Math.min(left, block.length);
    await write(length === block.length ? block : block.subarray(0, length));
    left -= length;
  }
  await write(tail);
  deflater.end();
  await finished;
  return { name, method: 8, data: Buffer.concat(out), crc: crc >>> 0, size: total };
}

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
const UTF8_NAMES = 0x0800;

export function writeRawZip(entries: readonly RawZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const declared = entry.declaredSize ?? entry.size;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(entry.crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(UTF8_NAMES, 8);
    directory.writeUInt16LE(entry.method, 10);
    directory.writeUInt16LE(DOS_TIME, 12);
    directory.writeUInt16LE(DOS_DATE, 14);
    directory.writeUInt32LE(entry.crc, 16);
    directory.writeUInt32LE(entry.data.length, 20);
    directory.writeUInt32LE(declared, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);

    for (const part of [local, name, entry.data]) {
      chunks.push(part);
      offset += part.length;
    }
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(
    central.reduce((sum, part) => sum + part.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, ...central, end]));
}
