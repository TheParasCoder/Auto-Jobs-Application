import { describe, expect, it } from 'vitest';

import { layoutPage } from './reading-order';
import type { LayoutItem } from './reading-order';

/** One run of 10 pt text; the width is what Helvetica would roughly need. */
const run = (str: string, x: number, y: number, h = 10): LayoutItem => ({
  str,
  x,
  y,
  w: str.length * h * 0.5,
  h,
});

describe('layoutPage', () => {
  it('reads a sidebar and a main column one after the other, whatever the drawing order', () => {
    const items: LayoutItem[] = [run('Asha Verma', 200, 50, 24)];
    // Drawn interleaved, and on baselines that do not line up.
    for (let row = 0; row < 8; row++) {
      items.push(run(`Main paragraph line number ${row} with enough text`, 244, 111 + row * 15.4));
      items.push(run(`Skill ${row}`, 36, 118 + row * 17));
    }
    const { lines, columnSplits } = layoutPage(items);
    const texts = lines.map((line) => line.text);
    expect(columnSplits).toBe(1);
    expect(texts[0]).toBe('Asha Verma');
    expect(texts.slice(1, 9)).toEqual(Array.from({ length: 8 }, (_, row) => `Skill ${row}`));
    expect(texts.slice(9)).toEqual(
      Array.from({ length: 8 }, (_, row) => `Main paragraph line number ${row} with enough text`),
    );
  });

  it('keeps a title and its right-aligned dates on one line, separated by a TAB', () => {
    const items: LayoutItem[] = [];
    for (let row = 0; row < 6; row++) {
      items.push(run(`Engineer ${row}`, 50, 100 + row * 40), run('2019 - 2021', 480, 100 + row * 40));
      items.push(run(`Employer ${row}, Pune, and a description of the work done there`, 50, 114 + row * 40));
    }
    const { lines, columnSplits } = layoutPage(items);
    expect(columnSplits).toBe(0);
    expect(lines[0]?.text).toBe('Engineer 0\t2019 - 2021');
    expect(lines[1]?.text).toBe('Employer 0, Pune, and a description of the work done there');
    expect(lines).toHaveLength(12);
  });

  it('joins the runs of one line with a space only where there is a gap', () => {
    const { lines } = layoutPage([run('Net', 50, 100), run('work', 65, 100), run('engineer', 90, 100)]);
    expect(lines.map((line) => line.text)).toEqual(['Network engineer']);
    expect(lines[0]?.items).toHaveLength(3);
  });

  it('survives degenerate input', () => {
    expect(layoutPage([]).lines).toEqual([]);
    expect(layoutPage([run('   ', 10, 10), { str: 'x', x: Number.NaN, y: 10, w: 5, h: 10 }]).lines).toEqual(
      [],
    );
    expect(layoutPage([run('only', 10, 10)]).text).toBe('only');
  });
});
