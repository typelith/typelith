import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutLatex } from '../../src/graphics/layout-math.ts';
import { layoutFlowchart } from '../../src/graphics/layout-flowchart.ts';

// The advance of a glyph, from the public layout: a \text box is its width plus a margin of 2 on each side.
const advance = g => (layoutLatex('\\text{' + g.text + '}').width - 4) * g.size / 20;

/** Every formula: a box, well-formed paths, glyphs inside the box that do not cover each other. */
function check(source) {
  const m = layoutLatex(source);
  assert.ok(m.width > 0 && m.height > 0);
  for (const p of m.paths) assert.ok(p.d.startsWith('M') && /[LC]/.test(p.d) && p.strokeWidth > 0, p.d);
  m.glyphs.forEach((a, i) => {
    assert.ok(a.x >= 0 && a.y > 0 && a.x < m.width && a.y < m.height, source);
    for (const b of m.glyphs.slice(0, i)) {
      assert.ok(a.x + advance(a) <= b.x + 0.001 || b.x + advance(b) <= a.x + 0.001
        || a.y + a.size * 0.23 <= b.y - b.size * 0.82 || b.y + b.size * 0.23 <= a.y - a.size * 0.82,
      source + ' ' + JSON.stringify([a, b]));
    }
  });
  return m;
}

test('math: roots, fractions and stretched delimiters', () => {
  const m = check(String.raw`\left(\frac{\sqrt[3]{x^2_i}}{\dfrac{1}{y}}\right)`);
  assert.equal(m.paths.length, 5);
  assert.ok(m.height > 60);
});

test('math: large operators take their bounds above and below, integrals at the side', () => {
  for (const op of ['sum', 'prod', 'int', 'iint', 'oint', 'lim']) {
    const m = check(`\\${op}_0^\\infty \\sin x \\in \\mathbb{R}`);
    assert.ok(m.glyphs.some(g => g.text === 'ℝ'));
    assert.ok(m.glyphs[0].y < m.glyphs[2].y && m.glyphs[1].y > m.glyphs[2].y, op);
  }
  const at = (m, text) => m.glyphs.find(g => g.text === text);
  let m = check(String.raw`\int_0^1 e^{-x}`);
  assert.ok(at(m, '0').x > at(m, '∫').x && at(m, '1').x === at(m, '0').x);
  assert.ok(at(m, 'e').x - at(m, '1').x >= at(m, '1').size * 0.65 + 3);
  // a leading minus is tight
  assert.ok(Math.abs(at(m, 'x').x - at(m, '-').x - at(m, '-').size * 0.45) < 0.001);
  m = check(String.raw`\int_{0}^{\infty} e`);
  assert.ok(at(m, 'e').x - at(m, '∞').x >= at(m, '∞').size + 3);
});

test('math: named delimiters, functions and matrices', () => {
  const m = check(String.raw`\left\{\tfrac{\alpha}{\beta}\right\} + \left|\log x\right|`);
  assert.equal(m.paths.length, 5);
  assert.equal(m.paths.filter(p => p.d.includes('C')).length, 2);
  assert.ok(m.glyphs.some(g => g.text === 'log' && !g.italic));
  assert.ok(m.glyphs.some(g => g.text === 'α' && g.italic));
  for (const env of ['pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'cases']) {
    const matrix = check(String.raw`\begin{${env}}a & \frac{b}{c} \\ \sqrt{d} & \text{else}\end{${env}}`);
    assert.equal(matrix.paths.length, env === 'cases' ? 3 : 4, env);
  }
});

test('flowchart: every direction, shape and edge operator, with a cycle and a self loop', () => {
  for (const dir of ['TD', 'TB', 'LR', 'RL']) {
    const g = layoutFlowchart(`graph ${dir}; A[中文开始] -->|go| B(yes) -.-> C{ok} ==> D((end)) --- E([x]); E-->A; A-->A %% loop`);
    assert.equal(g.error, '');
    assert.deepEqual(g.nodes.map(n => n.shape), ['rect', 'round', 'diamond', 'circle', 'stadium']);
    assert.equal(g.edges.length, 6);
    assert.ok(g.nodes[0].width > g.nodes[1].width);
    assert.equal(g.edges[0].label, 'go');
    assert.ok(g.edges[4].d.split('C').length > 2);
    for (const e of g.edges) {
      assert.ok(e.d.startsWith('M') && e.d.includes('C'));
      assert.equal(e.points === '', e.style === '---');
      assert.ok(!e.points.includes('NaN'));
    }
    for (const n of g.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.width <= g.width && n.y + n.height <= g.height);
  }
});

test('flowchart: crossing reduction, longest path, right to left, errors', () => {
  const g = layoutFlowchart('flowchart TD; A; B; C; D; A-->D; B-->C; C-->E; A-->E');
  const [a, b, c, d, e] = g.nodes;
  assert.equal(a.x < b.x, d.x < c.x);
  assert.ok(e.y > c.y && c.y > b.y);
  assert.equal(g.edges[3].d.split('C').length, 3);
  const rl = layoutFlowchart('flowchart RL\n A-->B; C-->D');
  assert.ok(rl.nodes[0].x > rl.nodes[1].x);
  for (const source of ['', 'graph XX', 'A-->', 'A[bad', 'A-->|bad']) assert.notEqual(layoutFlowchart(source).error, '', source);
});

test('math: a coordinate half way between two thousandths goes to the even one', () => {
  assert.equal(layoutLatex(String.raw`y\frac\frac]]`).paths[0].d, 'M17.600 20.062L33.793 20.062');
});

test('math: \\rightarrow inside \\left … \\right is an arrow, not the closing side', () => {
  const m = check(String.raw`\left( a \rightarrow b \right)`);
  assert.deepEqual(m.glyphs.map(g => g.text), ['a', '→', 'b']);
});

test('math: floor, ceiling and angle brackets, spacing commands, limits and what is not known', () => {
  const paths = side => check(String.raw`\left` + side[0] + String.raw` x\right` + side[1]).paths.map(p => p.d).join();
  const sides = [['|', '|'], ['\\lfloor', '\\rfloor'], ['\\lceil', '\\rceil'], ['\\langle', '\\rangle']].map(paths);
  assert.equal(new Set(sides).size, 4);
  for (const [source, drawn, error] of [
    [String.raw`n\!`, 'n', ''],
    [String.raw`\mathrm{d}x`, 'd x', ''],
    [String.raw`\sum\limits_0 x`, '0 ∑ x', ''],
    [String.raw`\vec{x}`, 'vec x', 'Unknown command \\vec'],
  ]) {
    const m = layoutLatex(source);
    assert.deepEqual([m.glyphs.map(g => g.text).join(' '), m.error], [drawn, error], source);
  }
  // the signs of an aligned block stand in one column
  const signs = check(String.raw`\begin{aligned} a &= b+c \\ long &= d \end{aligned}`).glyphs.filter(g => g.text === '=').map(g => g.x);
  assert.ok(signs.length === 2 && Math.abs(signs[0] - signs[1]) < 0.001, String(signs));
});

test('flowchart: quoted labels keep their closing marks, edges both ways lie apart', () => {
  const g = layoutFlowchart('A("f(x)") -->|yes| B["a]b"]; B -->|no| A');
  assert.equal(g.error, '');
  assert.deepEqual(g.nodes.map(n => n.label), ['f(x)', 'a]b']);
  const [to, back] = g.edges;
  assert.ok(Math.abs(to.lx - back.lx) + Math.abs(to.ly - back.ly) > 10);
});
