// Posting descriptions arrive as HTML written by strangers. Nothing of the markup is kept: the
// product stores and renders plain text only (overview section 4, rule 7).
import { MAX_DESCRIPTION_TEXT } from '@jaa/contracts';
import { truncate } from '@jaa/domain';
import { Parser } from 'htmlparser2';

/** Elements whose content is never text for a reader. */
const DROPPED: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'head',
  'title',
  'textarea',
  'select',
  'canvas',
  'audio',
  'video',
]);

/** Elements that start and end a paragraph (a blank line around them). */
const PARAGRAPH: ReadonlySet<string> = new Set([
  ...['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'table', 'blockquote', 'pre'],
  ...['section', 'article', 'header', 'footer', 'aside', 'figure', 'hr'],
]);

/** Elements that start and end a line. */
const LINE: ReadonlySet<string> = new Set([
  ...['div', 'li', 'tr', 'dt', 'dd', 'br', 'address', 'figcaption', 'caption', 'main', 'nav', 'form'],
  ...['fieldset', 'thead', 'tbody', 'tfoot', 'details', 'summary'],
]);

const CELL: ReadonlySet<string> = new Set(['td', 'th']);

/** Input beyond this is not parsed: a description is capped at 20,000 characters of text anyway. */
const MAX_HTML_INPUT = 2_000_000;

// Controls other than tab and line feed.
const CONTROLS = /(?![\t\n])\p{Cc}/gu;
// Soft hyphens, zero-width and direction-changing format characters, and the Unicode line separators.
const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}]/gu;

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(CONTROLS, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * HTML to plain text: block elements become line breaks, list items get a "- " marker, entities are
 * decoded once, scripts, styles and embedded content are dropped, and the result is cut to
 * `maxLength` characters (default 20,000). Never throws; markup that is not HTML is treated as text.
 */
export function htmlToText(html: string, maxLength: number = MAX_DESCRIPTION_TEXT): string {
  const out: string[] = [];
  let dropDepth = 0;
  // Breaks are owed, not written: "</div><div>" is one line break, not two.
  let owedBreaks = 0;
  let owedMarker = false;
  const owe = (breaks: number): void => {
    owedBreaks = Math.max(owedBreaks, breaks);
  };
  const parser = new Parser(
    {
      onopentag(name) {
        if (DROPPED.has(name)) {
          dropDepth += 1;
          return;
        }
        if (dropDepth > 0) return;
        if (name === 'br') owedBreaks = Math.min(2, owedBreaks + 1);
        // A paragraph that opens a list item is the item itself, not a new block ("<li><p>...</p></li>").
        else if (PARAGRAPH.has(name) && !owedMarker) owe(2);
        else if (LINE.has(name)) owe(1);
        else if (CELL.has(name) && owedBreaks === 0) out.push(' ');
        if (name === 'li') owedMarker = true;
      },
      onclosetag(name) {
        if (DROPPED.has(name)) {
          dropDepth = Math.max(0, dropDepth - 1);
          return;
        }
        if (dropDepth > 0) return;
        if (PARAGRAPH.has(name)) owe(2);
        else if (LINE.has(name) && name !== 'br') owe(1);
        if (name === 'li') {
          owedMarker = false;
          owedBreaks = 1;
        }
      },
      ontext(data) {
        if (dropDepth > 0) return;
        // Line breaks inside the markup are layout of the source, not of the text.
        const text = data.replace(/\s+/g, ' ');
        if (text === ' ') {
          if (owedBreaks === 0) out.push(' ');
          return;
        }
        if (owedBreaks > 0) out.push('\n'.repeat(owedBreaks));
        if (owedMarker) out.push('- ');
        owedBreaks = 0;
        owedMarker = false;
        out.push(text);
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.write(html.length > MAX_HTML_INPUT ? html.slice(0, MAX_HTML_INPUT) : html);
  parser.end();
  return truncate(tidy(out.join('')), maxLength);
}

/** Provider-supplied plain text, cleaned and capped the same way as converted HTML. */
export function cleanPlainText(text: string, maxLength: number = MAX_DESCRIPTION_TEXT): string {
  return truncate(tidy(text), maxLength);
}
