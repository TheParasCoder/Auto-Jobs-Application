// Deterministic, cross-platform ZIP of a built extension directory (Chrome Web Store upload format).
// fflate is pure JavaScript (no native zlib), so identical input bytes give an identical archive on
// Windows, Linux and macOS and across Node versions.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { zipSync, type Zippable } from 'fflate';

// ZIP stores DOS *local* time and fflate reads the Date with local-time getters, so the fixed
// timestamp must be built from LOCAL components; a UTC instant gives a different archive per time zone.
const FIXED_MTIME = new Date(2000, 0, 1, 12, 0, 0);

/** Forward-slash paths relative to `dir`, sorted by UTF-16 code unit (locale independent). */
export function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // NOT localeCompare
}

export interface ZipResult {
  outFile: string;
  files: string[];
  bytes: number;
  sha256: string;
}

export function zipDirectory(dir: string, outFile: string): ZipResult {
  const names = listFiles(dir);
  if (!names.includes('manifest.json')) {
    throw new Error(`${dir}: manifest.json must be at the root of the archive`);
  }
  const forbidden = names.filter(
    (name) => name.endsWith('.map') || name.startsWith('.') || name.includes('/.') || name.startsWith('_'),
  );
  if (forbidden.length > 0) throw new Error(`refusing to package: ${forbidden.join(', ')}`);

  const files: Zippable = {};
  for (const name of names) {
    files[name] = [readFileSync(path.join(dir, name)), { level: 9, mtime: FIXED_MTIME }];
  }
  const zip = zipSync(files);
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, zip);
  return {
    outFile,
    files: names,
    bytes: zip.length,
    sha256: createHash('sha256').update(zip).digest('hex'),
  };
}
