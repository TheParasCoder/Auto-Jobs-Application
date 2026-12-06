import { zlibSync } from 'fflate';

// pdfkit embeds the IDAT stream of a PNG verbatim, so the bytes of scanned.pdf depend on the deflate
// implementation used here. fflate is pure JavaScript and gives the same output on every platform and
// Node.js version; node:zlib does not promise that.

const CRC_TABLE = new Uint32Array(256).map((_, index) => {
  let c = index;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

/** 8-bit greyscale-as-RGB PNG without interlacing or timestamps. `pixel(x, y)` returns the grey level. */
export function makePng(width: number, height: number, pixel: (x: number, y: number) => number): Buffer {
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      raw.fill(pixel(x, y), y * stride + 1 + x * 3, y * stride + 4 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlibSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** A fake scanned page: light paper with dark bars where the lines of text would be. */
export function makeScanPng(width = 240, height = 320, seed = 0): Buffer {
  return makePng(width, height, (x, y) => {
    const inMargin = x < 20 || x > width - 20 || y < 20 || y > height - 20;
    const bar = !inMargin && (y + seed) % 16 < 5 && (x * 7 + y * 13 + seed) % 11 !== 0;
    return bar ? 60 : 235;
  });
}
