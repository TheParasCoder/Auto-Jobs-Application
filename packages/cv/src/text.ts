import type { ExtractedDocument } from './types';

/** The document as plain text: one line per text line, a blank line between pages. */
export function documentText(document: ExtractedDocument): string {
  const parts: string[] = [];
  let page = document.lines[0]?.page ?? 1;
  for (const line of document.lines) {
    if (line.page !== page) {
      parts.push('');
      page = line.page;
    }
    parts.push(line.text);
  }
  return parts.join('\n');
}
