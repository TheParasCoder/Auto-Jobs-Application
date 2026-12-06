// Stable extension ids for the staging and local-test targets.
//   tsx scripts/extension-key.ts generate <target>   writes keys/<target>.json ({ key, extensionId }) once
//   tsx scripts/extension-key.ts id <base64-spki>    prints the id of an existing manifest "key"
// Chrome derives the id from the PUBLIC key only: the manifest "key" is the base64 DER
// SubjectPublicKeyInfo and the id is the first 128 bits of its SHA-256, written with a-p for 0-f.
// An unpacked extension never needs the private half, so it is thrown away and never stored.
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface ExtensionKey {
  key: string;
  extensionId: string;
}

export type KeyedTarget = 'staging' | 'local-test' | 'production';

export function extensionIdFromSpki(spkiDer: Uint8Array): string {
  const hex = createHash('sha256').update(spkiDer).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join('');
}

/** @param manifestKey base64 DER SPKI, i.e. the manifest "key" value */
export function extensionIdFromManifestKey(manifestKey: string): string {
  const der = Buffer.from(manifestKey, 'base64');
  // Round trip through node:crypto so a malformed key fails loudly instead of giving a wrong id.
  const canonical = createPublicKey({ key: der, format: 'der', type: 'spki' }).export({
    format: 'der',
    type: 'spki',
  });
  if (!canonical.equals(der)) throw new Error('manifest key is not a canonical DER SubjectPublicKeyInfo');
  return extensionIdFromSpki(der);
}

export function generateExtensionKey(): ExtensionKey {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { key: der.toString('base64'), extensionId: extensionIdFromSpki(der) };
}

const keyFileUrl = (target: KeyedTarget): URL => new URL(`../keys/${target}.json`, import.meta.url);

export function readExtensionKey(target: KeyedTarget): ExtensionKey {
  const parsed = JSON.parse(readFileSync(keyFileUrl(target), 'utf8')) as Partial<ExtensionKey>;
  if (typeof parsed.key !== 'string' || typeof parsed.extensionId !== 'string') {
    throw new Error(`keys/${target}.json must contain { key, extensionId }`);
  }
  if (extensionIdFromManifestKey(parsed.key) !== parsed.extensionId) {
    throw new Error(`keys/${target}.json: extensionId does not match the key`);
  }
  return { key: parsed.key, extensionId: parsed.extensionId };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, arg] = process.argv.slice(2);
  if (command === 'generate' && (arg === 'staging' || arg === 'local-test' || arg === 'production')) {
    const file = fileURLToPath(keyFileUrl(arg));
    if (existsSync(file)) {
      // Regenerating would change the extension id that servers allow-list.
      console.error(`${file} already exists; delete it first if you really want a new extension id`);
      process.exit(1);
    }
    mkdirSync(fileURLToPath(new URL('../keys/', import.meta.url)), { recursive: true });
    const generated = generateExtensionKey();
    writeFileSync(file, `${JSON.stringify(generated, null, 2)}\n`);
    console.log(`${arg}: ${generated.extensionId}`);
  } else if (command === 'id' && arg !== undefined) {
    console.log(extensionIdFromManifestKey(arg));
  } else {
    console.error('usage: extension-key.ts generate <staging|local-test|production> | id <base64-spki>');
    process.exit(2);
  }
}
