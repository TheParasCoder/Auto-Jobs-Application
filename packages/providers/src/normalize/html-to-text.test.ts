import { describe, expect, it } from 'vitest';

import { cleanPlainText, htmlToText } from './html-to-text';

describe('htmlToText', () => {
  it.each([
    ['', ''],
    ['plain words', 'plain words'],
    ['<p>One</p><p>Two</p>', 'One\n\nTwo'],
    ['<div>One</div><div>Two</div>', 'One\nTwo'],
    ['One<br>Two<br/>Three', 'One\nTwo\nThree'],
    [
      '<h2>What you will do</h2><ul><li>Run DNS</li><li>Run DHCP</li></ul>',
      'What you will do\n\n- Run DNS\n- Run DHCP',
    ],
    ['<ul><li><p>Wrapped item</p></li><li><p>Second</p></li></ul>', '- Wrapped item\n- Second'],
    [
      '<p>Tom &amp; Jerry &lt;3 &quot;quotes&quot; &#39;x&#39; &nbsp;end</p>',
      'Tom & Jerry <3 "quotes" \'x\' end',
    ],
    ['<p>a   lot\n   of\t\tspace</p>', 'a lot of space'],
    [
      '<table><tr><th>Skill</th><th>Years</th></tr><tr><td>Cisco</td><td>3</td></tr></table>',
      'Skill Years\nCisco 3',
    ],
    [
      '<p>Read <a href="https://example.com/x?y=1" onclick="steal()">the guide</a> first</p>',
      'Read the guide first',
    ],
    ['<b>Bold</b> and <i>italic</i> stay <span>inline</span>', 'Bold and italic stay inline'],
    ['<p>Unclosed <b>markup<p>next', 'Unclosed markup\n\nnext'],
    ['<P>UPPER</P><DIV>case</DIV>', 'UPPER\n\ncase'],
    ['<!-- note --><p>Visible</p>', 'Visible'],
  ])('converts %j', (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it('drops scripts, styles and embedded content with everything inside them', () => {
    const html = [
      '<style>p { color: red }</style>',
      '<script>alert("x < y")</script>',
      '<p>Kept</p>',
      '<iframe src="https://evil.example/">inner</iframe>',
      '<noscript>no script</noscript>',
      '<svg><text>vector</text></svg>',
      '<template><p>template</p></template>',
      '<img src="data:image/png;base64,AAAA" alt="alt text" onerror="steal()">',
      '<select><option>choice</option></select>',
      '<p>Also kept</p>',
    ].join('');
    expect(htmlToText(html)).toBe('Kept\n\nAlso kept');
  });

  it('leaves no markup behind for hostile input', () => {
    const hostile =
      '<p onmouseover="x()">Hello</p><scr<script>ipt>alert(1)</scr</script>ipt><a href="javascript:alert(1)">link</a>';
    const text = htmlToText(hostile);
    expect(text).toContain('Hello');
    expect(text).toContain('link');
    expect(text).not.toMatch(/<\/?[a-z]/i);
    expect(text).not.toContain('javascript:');
    expect(text).not.toContain('onmouseover');
  });

  it('decodes entities exactly once', () => {
    expect(htmlToText('<p>R&amp;D uses &amp;lt;b&amp;gt;</p>')).toBe('R&D uses &lt;b&gt;');
  });

  it('removes control and invisible characters', () => {
    const zeroWidth = String.fromCharCode(0x200b);
    const bom = String.fromCharCode(0xfeff);
    const bell = String.fromCharCode(7);
    const overrideRtl = String.fromCharCode(0x202e);
    expect(htmlToText(`<p>Net${zeroWidth}work${bom} ${bell}Engi${overrideRtl}neer</p>`)).toBe(
      'Network Engineer',
    );
  });

  it('collapses runs of blank lines', () => {
    expect(htmlToText('<p>A</p><p></p><div><br><br><br></div><p>B</p>')).toBe('A\n\nB');
  });

  it('caps the result at 20,000 characters by default and at the given length', () => {
    const long = `<p>${'word '.repeat(10_000)}</p>`;
    const text = htmlToText(long);
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(text.endsWith('…')).toBe(true);
    expect(htmlToText('<p>abcdefghij</p>', 5)).toHaveLength(5);
  });

  it('survives very large and deeply nested input', () => {
    const nested = `${'<div>'.repeat(20_000)}deep${'</div>'.repeat(20_000)}`;
    expect(htmlToText(nested)).toBe('deep');
    const huge = `<p>start</p><img src="data:image/png;base64,${'A'.repeat(3_000_000)}"><p>never parsed</p>`;
    expect(htmlToText(huge)).toBe('start');
  });
});

describe('cleanPlainText', () => {
  it('normalises line endings and spacing without touching the words', () => {
    expect(cleanPlainText('  Line one\r\n\r\n\r\n\r\nLine   two \r\n')).toBe('Line one\n\nLine two');
    expect(cleanPlainText('abcdef', 3)).toHaveLength(3);
  });
});
