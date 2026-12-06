// A minimal Compound File Binary writer (OLE2, version 3, 512-byte sectors), just enough to produce the
// container Word writes for a password-protected document. Every stream is padded to 4096 bytes so no
// mini stream is needed.

const SECTOR = 512;
const STREAM_BYTES = 4096;
const FREE_SECTOR = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;
const NO_STREAM = 0xffffffff;

export const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

function directoryEntry(
  name: string,
  type: 0 | 2 | 5,
  right: number,
  child: number,
  start: number,
  size: number,
): Buffer {
  const entry = Buffer.alloc(128);
  const encoded = Buffer.from(name, 'utf16le');
  encoded.copy(entry, 0);
  entry.writeUInt16LE(name === '' ? 0 : encoded.length + 2, 64); // length in bytes, with the terminator
  entry[66] = type;
  entry[67] = 1; // black node
  entry.writeUInt32LE(NO_STREAM, 68); // left sibling
  entry.writeUInt32LE(right, 72);
  entry.writeUInt32LE(child, 76);
  entry.writeUInt32LE(start, 116);
  entry.writeUInt32LE(size, 120);
  return entry;
}

export function makeCompoundFile(streams: ReadonlyMap<string, Uint8Array>): Uint8Array {
  // Siblings are ordered by name length, then by upper-cased code units; a right-leaning chain is a valid tree.
  const names = [...streams.keys()].sort(
    (a, b) => a.length - b.length || (a.toUpperCase() < b.toUpperCase() ? -1 : 1),
  );
  if (names.length > 3) throw new RangeError('at most 3 streams fit in one directory sector');

  const header = Buffer.alloc(SECTOR);
  Buffer.from(OLE_MAGIC).copy(header, 0);
  header.writeUInt16LE(0x003e, 24); // minor version
  header.writeUInt16LE(0x0003, 26); // major version 3
  header.writeUInt16LE(0xfffe, 28); // little endian
  header.writeUInt16LE(9, 30); // sector shift (512 bytes)
  header.writeUInt16LE(6, 32); // mini sector shift (64 bytes)
  header.writeUInt32LE(1, 44); // number of FAT sectors
  header.writeUInt32LE(1, 48); // first directory sector
  header.writeUInt32LE(4096, 56); // mini stream cutoff
  header.writeUInt32LE(END_OF_CHAIN, 60); // first mini FAT sector
  header.writeUInt32LE(END_OF_CHAIN, 68); // first DIFAT sector
  header.writeUInt32LE(0, 76); // DIFAT[0]: sector 0 holds the FAT
  for (let index = 1; index < 109; index++) header.writeUInt32LE(FREE_SECTOR, 76 + index * 4);

  const fat = Buffer.alloc(SECTOR, 0xff);
  fat.writeUInt32LE(FAT_SECTOR, 0);
  fat.writeUInt32LE(END_OF_CHAIN, 4); // the directory is sector 1 only

  const directory = Buffer.alloc(SECTOR);
  directoryEntry('Root Entry', 5, NO_STREAM, names.length > 0 ? 1 : NO_STREAM, END_OF_CHAIN, 0).copy(
    directory,
    0,
  );
  const data: Buffer[] = [];
  const sectorsPerStream = STREAM_BYTES / SECTOR;
  let sector = 2;
  names.forEach((name, index) => {
    const body = Buffer.alloc(STREAM_BYTES);
    body.set((streams.get(name) ?? new Uint8Array(0)).subarray(0, STREAM_BYTES));
    for (let s = 0; s < sectorsPerStream; s++) {
      fat.writeUInt32LE(s === sectorsPerStream - 1 ? END_OF_CHAIN : sector + s + 1, (sector + s) * 4);
    }
    const right = index + 1 < names.length ? index + 2 : NO_STREAM;
    directoryEntry(name, 2, right, NO_STREAM, sector, STREAM_BYTES).copy(directory, (index + 1) * 128);
    sector += sectorsPerStream;
    data.push(body);
  });
  for (let index = names.length + 1; index < 4; index++) {
    directoryEntry('', 0, NO_STREAM, NO_STREAM, 0, 0).copy(directory, index * 128);
  }
  return new Uint8Array(Buffer.concat([header, fat, directory, ...data]));
}
