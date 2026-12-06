export interface SkillToken {
  /** Lower-case form used for lookups. */
  norm: string;
  /** The text exactly as written. */
  raw: string;
  index: number;
  end: number;
}

// A token is a run of letters/digits, optionally followed by `+`/`#` (C++, C#, A+), or the literal
// `.NET` when it does not continue a word (so "ASP.NET" and "example.net" are not `.NET`).
const TOKEN = /(?<![\p{L}\p{N}])\.net(?![\p{L}\p{N}])|[\p{L}\p{N}]+[+#]*/giu;

/**
 * Splits text into word tokens. A trailing `+`/`#` is kept only when `suffixVocabulary` knows the
 * resulting token ("c++", "a+"); otherwise it is punctuation ("5+ years", "Java+Spring").
 */
export function tokenize(text: string, suffixVocabulary?: ReadonlySet<string>): SkillToken[] {
  const tokens: SkillToken[] = [];
  for (const match of text.matchAll(TOKEN)) {
    let raw = match[0];
    let norm = raw.toLowerCase();
    if (suffixVocabulary !== undefined && /[+#]$/.test(norm) && !suffixVocabulary.has(norm)) {
      raw = raw.replace(/[+#]+$/, '');
      norm = raw.toLowerCase();
    }
    tokens.push({ norm, raw, index: match.index, end: match.index + raw.length });
  }
  return tokens;
}

// What may sit between two tokens of one multi-word alias: a space or two, a line wrap, a single
// dot, or one of - / _ with optional spaces ("Wi-Fi", "TCP / IP", "node.js", "Active\nDirectory").
const TIGHT_GAP = /^(?:[ \t\u00A0]{1,2}|[ \t]*\r?\n[ \t]*|\.|[ \t\u00A0]?[-\u2010\u2011–/_][ \t\u00A0]?)$/;

export function isTightGap(gap: string): boolean {
  return TIGHT_GAP.test(gap);
}
