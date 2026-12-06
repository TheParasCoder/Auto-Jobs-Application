import { describe, expect, it } from 'vitest';

import {
  containsWords,
  foldKey,
  foldText,
  normalizeWhitespace,
  slugify,
  snippetAround,
  toPlainLines,
  truncate,
} from './index';

describe('normalizeWhitespace', () => {
  it.each([
    ['  a  b  ', 'a b'],
    ['a\u00A0b\tc\r\nd', 'a b c d'],
    ['zero\u200Bwidth\uFEFF', 'zerowidth'],
    ['', ''],
    [' \n\t ', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeWhitespace(input)).toBe(expected);
  });
});

describe('truncate', () => {
  it.each([
    ['short', 10, 'short'],
    ['exactly10!', 10, 'exactly10!'],
    ['a longer sentence', 9, 'a longer…'],
    ['abc', 0, ''],
    ['abcdef', 1, '…'],
  ])('%j at %i -> %j', (input, max, expected) => {
    expect(truncate(input, max)).toBe(expected);
  });

  it('never exceeds the limit and never splits a surrogate pair', () => {
    const out = truncate('ab😀😀😀', 4);
    expect(out.length).toBeLessThanOrEqual(4);
    expect(out).toBe('ab…');
  });

  it('accepts a custom ellipsis', () => {
    expect(truncate('abcdefgh', 6, '...')).toBe('abc...');
  });
});

describe('toPlainLines', () => {
  it('splits on every kind of line break and drops blank lines', () => {
    expect(toPlainLines('one\r\n\r\n two  words \n\u2028three\rfour')).toEqual([
      'one',
      'two words',
      'three',
      'four',
    ]);
    expect(toPlainLines('')).toEqual([]);
  });
});

describe('snippetAround', () => {
  it('stays inside the line of the match', () => {
    const text = 'first line\nSkills: Cisco, Fortinet\nlast line';
    const index = text.indexOf('Fortinet');
    expect(snippetAround(text, index, 8)).toBe('Skills: Cisco, Fortinet');
  });

  it('marks cuts with an ellipsis', () => {
    const text = `${'x'.repeat(100)} needle ${'y'.repeat(100)}`;
    const out = snippetAround(text, 101, 6, 10);
    expect(out.startsWith('…')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
    expect(out).toContain('needle');
  });
});

describe('folding', () => {
  it('folds accents and case', () => {
    expect(foldText('  Zürich  CÔTE ')).toBe('zurich cote');
  });

  it.each([
    ['U.A.E.', 'uae'],
    ["Côte d'Ivoire", 'cote d ivoire'],
    ['Acme, Inc.', 'acme inc'],
    ['---', ''],
  ])('foldKey(%j) -> %j', (input, expected) => {
    expect(foldKey(input)).toBe(expected);
  });

  it.each([
    ['Q-SYS Designer', 'q-sys-designer'],
    ['  C++ / C#  ', 'c-c'],
    ['', ''],
  ])('slugify(%j) -> %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('matches whole words only', () => {
    expect(containsWords('panaji goa india', 'goa')).toBe(true);
    expect(containsWords('goalkeeper india', 'goa')).toBe(false);
    expect(containsWords('anything', '')).toBe(false);
  });
});
