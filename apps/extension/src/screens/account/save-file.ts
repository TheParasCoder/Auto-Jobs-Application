// Saving bytes the API returned (a CV, the data export) as a file. The panel has no `downloads`
// permission and needs none: a same-document link with the `download` attribute is enough.

const UNSAFE_NAME_CHARACTERS = /[\\/:*?"<>|]/g;

function withoutControlCharacters(text: string): string {
  return [...text].filter((character) => character.charCodeAt(0) >= 32).join('');
}

/** A file name without path separators or control characters; `fallback` when nothing usable is left. */
export function safeFilename(name: string | null | undefined, fallback: string): string {
  const cleaned = withoutControlCharacters(name ?? '')
    .replace(UNSAFE_NAME_CHARACTERS, '_')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 200);
  return cleaned === '' ? fallback : cleaned;
}

/** Hands the blob to the browser as a download. Must be called from a click handler chain. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // The browser has taken its own reference by now; the address is released a little later.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
