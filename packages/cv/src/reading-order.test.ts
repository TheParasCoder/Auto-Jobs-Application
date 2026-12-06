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

  describe('a sidebar on the same baseline grid as the main column', () => {
    const SIDEBAR = [
      'CONTACT',
      'asha@example.com',
      '+91 98765 43210',
      'SKILLS',
      'Cisco',
      'Fortinet',
      'Linux',
      'Python',
    ];
    const MAIN = [
      'EXPERIENCE',
      'Network Engineer',
      'Acme Networks, Bengaluru | Mar 2021 - Present',
      '- Ran the campus network for 2,000 users.',
      'IT Support Engineer',
      'Globex Services, Pune | Jun 2018 - Feb 2021',
      '- Resolved 40 tickets a week.',
      'EDUCATION',
    ];
    // Same font size, same leading, same top: every sidebar row sits exactly beside a main row.
    const grid = (sideX: number, mainX: number): LayoutItem[] => [
      run('Asha Verma', 200, 50, 24),
      ...MAIN.map((text, row) => run(text, mainX, 110 + row * 15)),
      ...SIDEBAR.map((text, row) => run(text, sideX, 110 + row * 15)),
    ];

    it('is read as a column of its own when it stands on the left', () => {
      const { lines, columnSplits } = layoutPage(grid(36, 230));
      expect(columnSplits).toBe(1);
      expect(lines.map((line) => line.text)).toEqual(['Asha Verma', ...SIDEBAR, ...MAIN]);
    });

    it('is read as a column of its own when it stands on the right', () => {
      const { lines, columnSplits } = layoutPage(grid(420, 36));
      expect(columnSplits).toBe(1);
      expect(lines.map((line) => line.text)).toEqual(['Asha Verma', ...MAIN, ...SIDEBAR]);
    });

    it('never glues a heading to a row of the other column', () => {
      for (const items of [grid(36, 230), grid(420, 36)]) {
        expect(layoutPage(items).lines.filter((line) => line.text.includes('\t'))).toEqual([]);
      }
    });
  });

  it('keeps a title with its place and an employer with its dates, two annotated rows at a time', () => {
    const items: LayoutItem[] = [];
    for (let role = 0; role < 4; role++) {
      const y = 100 + role * 60;
      items.push(run(`Engineer ${role}`, 50, y), run('Bengaluru', 480, y));
      items.push(run(`Employer ${role}`, 50, y + 14), run('2019 - 2021', 480, y + 14));
      items.push(run('A description of the work that was done there, in a full line', 50, y + 28));
      items.push(run('and a second line of it that says how it went.', 50, y + 42));
    }
    const { lines, columnSplits } = layoutPage(items);
    expect(columnSplits).toBe(0);
    expect(lines[0]?.text).toBe('Engineer 0\tBengaluru');
    expect(lines[1]?.text).toBe('Employer 0\t2019 - 2021');
    expect(lines).toHaveLength(16);
  });

  it('keeps the rows of a "Label: value" table together', () => {
    const labels = ['Name:', 'Phone:', 'Email:', 'City:', 'Languages:', 'Nationality:'];
    const items = labels.flatMap((label, row) => [
      run(label, 50, 100 + row * 16),
      run(`the value that belongs to row number ${row}`, 200, 100 + row * 16),
    ]);
    const { lines, columnSplits } = layoutPage(items);
    expect(columnSplits).toBe(0);
    expect(lines.map((line) => line.text)).toEqual(
      labels.map((label, row) => `${label}\tthe value that belongs to row number ${row}`),
    );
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
