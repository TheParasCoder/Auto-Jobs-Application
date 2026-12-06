// Draws the toolbar / store icons in pure Node (no image library) and writes public/icons/icon-<size>.png.
// The PNGs are committed; run `pnpm --filter @jaa/extension icons` only when the artwork changes.
//   tsx scripts/generate-icons.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { ICON_SIZES } from './manifest';

type Rgb = readonly [number, number, number];
const BACKGROUND: Rgb = [29, 78, 216];
const FOREGROUND: Rgb = [255, 255, 255];
const SAMPLES = 4; // 4 x 4 supersampling per pixel

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function encodePng(size: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bit, RGBA, deflate, no filter method, no interlace
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size); // each scanline starts with filter type 0
  for (let y = 0; y < size; y += 1) {
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Distance from point p to the segment a-b (unit square coordinates). */
function distanceToSegment(px: number, py: number, a: readonly number[], b: readonly number[]): number {
  const [ax = 0, ay = 0] = a;
  const [bx = 0, by = 0] = b;
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function insideRoundedSquare(x: number, y: number, radius: number): boolean {
  const cx = Math.min(Math.max(x, radius), 1 - radius);
  const cy = Math.min(Math.max(y, radius), 1 - radius);
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 && Math.hypot(x - cx, y - cy) <= radius;
}

// A check mark: the product's promise is "reviewed, then sent".
const CHECK = [
  [0.27, 0.53],
  [0.44, 0.7],
  [0.75, 0.33],
] as const;
const STROKE = 0.075;

function drawIcon(size: number): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let background = 0;
      let foreground = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const u = (x + (sx + 0.5) / SAMPLES) / size;
          const v = (y + (sy + 0.5) / SAMPLES) / size;
          if (!insideRoundedSquare(u, v, 0.22)) continue;
          background += 1;
          const distance = Math.min(
            distanceToSegment(u, v, CHECK[0], CHECK[1]),
            distanceToSegment(u, v, CHECK[1], CHECK[2]),
          );
          if (distance <= STROKE) foreground += 1;
        }
      }
      const total = SAMPLES * SAMPLES;
      const mix = background === 0 ? 0 : foreground / background;
      const offset = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[offset + channel] = Math.round(
          (BACKGROUND[channel] ?? 0) * (1 - mix) + (FOREGROUND[channel] ?? 0) * mix,
        );
      }
      rgba[offset + 3] = Math.round((background / total) * 255);
    }
  }
  return rgba;
}

const outDir = new URL('../public/icons/', import.meta.url);
mkdirSync(fileURLToPath(outDir), { recursive: true });
for (const size of ICON_SIZES) {
  const file = fileURLToPath(new URL(`icon-${size}.png`, outDir));
  writeFileSync(file, encodePng(size, drawIcon(size)));
  console.log(`wrote ${file}`);
}
