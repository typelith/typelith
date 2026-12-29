// Display math, in logical pixels, the same on every host. Glyph y is the alphabetic baseline.
import type { MathGlyph, MathLayout, MathPath } from '../host/protocol/contract.js';

type Point = { cmd: string; x: number; y: number };
type Line = { width: number; path: Point[] };

// Paths stay numeric while boxes are composed. Height above and below the local
// baseline is tracked separately, including for cells with different depths.
class Row {
  w = 0;
  up = 0;
  down = 0;
  glyphs: MathGlyph[] = [];
  lines: Line[] = [];

  put(x: number, y: number, other: Row): void {
    this.w = Math.max(this.w, x + other.w);
    this.up = Math.max(this.up, other.up - y);
    this.down = Math.max(this.down, other.down + y);
    for (const g of other.glyphs) {
      g.x += x;
      g.y += y;
      this.glyphs.push(g);
    }
    for (const line of other.lines) {
      for (const p of line.path) {
        p.x += x;
        p.y += y;
      }
      this.lines.push(line);
    }
  }

  scripts(sup: Row | undefined, sub: Row | undefined, limits: boolean, f: number): Row {
    const out = new Row();
    const width = Math.max(this.w, sup?.w ?? 0, sub?.w ?? 0);
    const x = (w: number): number => (limits ? (width - w) / 2 : this.w + f * 0.06);
    if (sup !== undefined) {
      const y = limits ? -this.up - f * 0.12 - sup.down : Math.min(-this.up * 0.65, -sup.down - f * 0.15);
      out.put(x(sup.w), y, sup);
    }
    if (sub !== undefined) {
      const y = limits ? this.down + f * 0.12 + sub.up : Math.max(this.down * 0.8, sub.up + f * 0.05);
      out.put(x(sub.w), y, sub);
    }
    out.put(limits ? (width - this.w) / 2 : 0, 0, this);
    return out;
  }
}

function emWidth(c: string): number {
  switch (c) {
    case 'i': case 'j': case 'l': case ' ': case '.': case ',': return 0.36;
    case 'f': case 'r': case 't': case '-': case '∫': return 0.45;
    case 'W': case 'M': case '∑': case '∏': return 0.96;
    case '∞': return 1;
  }
  if (c >= 'a' && c <= 'z' && c !== 'm' && c !== 'w') return 0.58;
  return c.codePointAt(0)! >= 0x2e80 ? 1 : 0.65;
}

function glyph(text: string, size: number, italic: boolean): Row {
  const row = new Row();
  let em = 0;
  for (const c of text) em += emWidth(c);
  row.w = em * size;
  row.up = size * 0.82;
  row.down = size * 0.23;
  row.glyphs.push({ text, x: 0, y: 0, size, italic });
  return row;
}

function space(w: number): Row {
  const row = new Row();
  row.w = w;
  return row;
}

function fraction(a: Row, b: Row, f: number): Row {
  const w = Math.max(a.w, b.w) + f * 0.4;
  const axis = -f * 0.25;
  const out = space(w);
  out.put((w - a.w) / 2, axis - f * 0.17 - a.down, a);
  out.put((w - b.w) / 2, axis + f * 0.17 + b.up, b);
  out.lines.push({ width: f * 0.06, path: [{ cmd: 'M', x: 0, y: axis }, { cmd: 'L', x: w, y: axis }] });
  return out;
}

function radical(index: Row | undefined, body: Row, f: number): Row {
  const out = new Row();
  const x = index?.w ?? 0;
  const top = -body.up - f * 0.18;
  const bottom = body.down;
  const hook = bottom - f * 0.44;
  if (index !== undefined) out.put(0, hook - index.down - f * 0.1, index);
  out.put(x + f * 0.92, 0, body);
  out.w += f * 0.1;
  out.up = Math.max(out.up, -top + f * 0.05);
  out.lines.push({
    width: f * 0.07,
    path: [
      { cmd: 'M', x, y: hook },
      { cmd: 'L', x: x + f * 0.15, y: hook - f * 0.08 },
      { cmd: 'L', x: x + f * 0.36, y: bottom },
      { cmd: 'L', x: x + f * 0.8, y: top },
      { cmd: 'L', x: out.w, y: top },
    ],
  });
  return out;
}

function surround(body: Row, left: string, right: string, f: number): Row {
  const out = new Row();
  const top = -Math.max(body.up, f * 0.75) - f * 0.08;
  const bottom = Math.max(body.down, f * 0.2) + f * 0.08;
  const w = f * 0.52;
  out.put(left === '.' ? 0 : w, 0, body);
  const sides: { ch: string; x: number }[] = [{ ch: left, x: 0 }, { ch: right, x: out.w }];
  for (const { ch, x } of sides) {
    if (ch === '.') continue;
    const path: Point[] = [];
    const point = (cmd: string, u: number, v: number): void => {
      const a = ')]}⌋⌉⟩'.includes(ch) ? 1 - u : u;
      path.push({ cmd, x: x + w * a, y: top + (bottom - top) * v });
    };
    switch (ch) {
      case '(': case ')':
        point('M', 0.8, 0);
        point('C', 0.06, 0.18);
        point(' ', 0.06, 0.82);
        point(' ', 0.8, 1);
        break;
      case '[': case ']':
        point('M', 0.8, 0);
        point('L', 0.3, 0);
        point('L', 0.3, 1);
        point('L', 0.8, 1);
        break;
      case '{': case '}':
        point('M', 0.9, 0);
        point('C', 0.2, 0);
        point(' ', 0.7, 0.44);
        point(' ', 0.1, 0.5);
        point('C', 0.7, 0.56);
        point(' ', 0.2, 1);
        point(' ', 0.9, 1);
        break;
      case '⌊': case '⌋':
        point('M', 0.3, 0);
        point('L', 0.3, 1);
        point('L', 0.8, 1);
        break;
      case '⌈': case '⌉':
        point('M', 0.8, 0);
        point('L', 0.3, 0);
        point('L', 0.3, 1);
        break;
      case '⟨': case '⟩':
        point('M', 0.8, 0);
        point('L', 0.2, 0.5);
        point('L', 0.8, 1);
        break;
      default:
        point('M', 0.5, 0);
        point('L', 0.5, 1);
    }
    out.lines.push({ width: f * 0.065, path });
    out.w = Math.max(out.w, x + w);
  }
  out.up = -top;
  out.down = bottom;
  return out;
}

const SYMBOLS = new Map<string, string>(`alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ
vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ omicron ο pi π rho ρ sigma σ tau τ upsilon υ phi ϕ varphi φ chi χ
psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω sum ∑ prod ∏ int ∫
iint ∬ oint ∮ times × div ÷ cdot · pm ± mp ∓ le ≤ leq ≤ ge ≥ geq ≥ ne ≠ neq ≠ approx ≈ equiv ≡ infty ∞ partial ∂
nabla ∇ in ∈ notin ∉ subset ⊂ subseteq ⊆ cup ∪ cap ∩ forall ∀ exists ∃ to → rightarrow → leftarrow ← Rightarrow ⇒
iff ⇔ ldots … cdots ⋯ emptyset ∅`.split(/\s+/).flatMap((word, i, words): [string, string][] => (i % 2 === 0 ? [[word, words[i + 1]!]] : [])));

const symbol = (name: string): string => SYMBOLS.get(name) ?? name;

const DOUBLE_STRUCK = new Map<string, string>([['C', 'ℂ'], ['H', 'ℍ'], ['N', 'ℕ'], ['P', 'ℙ'], ['Q', 'ℚ'], ['R', 'ℝ'], ['Z', 'ℤ']]);

function blackboard(c: string): string {
  const special = DOUBLE_STRUCK.get(c);
  if (special !== undefined) return special;
  const code = c.codePointAt(0)!;
  if (c >= 'A' && c <= 'Z') return String.fromCodePoint(0x1d538 + code - 65);
  if (c >= 'a' && c <= 'z') return String.fromCodePoint(0x1d552 + code - 97);
  if (c >= '0' && c <= '9') return String.fromCodePoint(0x1d7d8 + code - 48);
  return c;
}

const SPACED = new Set(['+', '-', '=', '<', '>', '×', '·', '÷', '±', '≤', '≥', '≠', '≈', '∈', '→']);
const NAMED = new Set(['sin', 'cos', 'tan', 'ln', 'log', 'exp', 'max', 'min', 'det']);
// Operator names that are written as they read.
const KNOWN_WORDS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan', 'ln', 'lg', 'log', 'exp',
  'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg', 'Pr', 'liminf', 'limsup']);

class Parser {
  s: string;
  /** Empty, or the first command that is not supported; its name is drawn as text. */
  error = '';
  constructor(source: string) {
    this.s = source;
  }

  take(prefix: string): boolean {
    this.s = this.s.trimStart();
    if (!this.s.startsWith(prefix)) return false;
    this.s = this.s.slice(prefix.length);
    return true;
  }

  /** One command name (without its backslash) or one character. */
  token(): string {
    this.s = this.s.trimStart();
    const slash = this.take('\\');
    let n = 0;
    if (slash) n = /^[A-Za-z]*/.exec(this.s)![0].length;
    if (n === 0) {
      const first = this.s.codePointAt(0);
      n = first === undefined ? 0 : first > 0xffff ? 2 : 1;
    }
    const token = this.s.slice(0, n);
    this.s = this.s.slice(n);
    return token;
  }

  /** The text of a braced argument, unparsed; an open brace takes the rest. */
  raw(): string {
    if (!this.take('{')) return this.token();
    const s = this.s;
    let depth = 1;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        this.s = s.slice(i + 1);
        return s.slice(0, i);
      }
    }
    this.s = '';
    return s;
  }

  delimiter(): string {
    const token = this.token();
    switch (token) {
      case 'lbrace': return '{';
      case 'rbrace': return '}';
      case 'vert': case 'rvert': case 'lvert': return '|';
      case 'lfloor': return '⌊';
      case 'rfloor': return '⌋';
      case 'lceil': return '⌈';
      case 'rceil': return '⌉';
      case 'langle': return '⟨';
      case 'rangle': return '⟩';
    }
    const first = token.codePointAt(0);
    return first === undefined ? '.' : String.fromCodePoint(first);
  }

  row(f: number, depth: number, stop: string): Row {
    const out = new Row();
    for (;;) {
      this.s = this.s.trimStart();
      if (this.s === '' || (stop !== '' && this.s.startsWith(stop) && !/^\\right[A-Za-z]/.test(this.s))
        || (stop === '&' && (this.s.startsWith('\\\\') || this.s.startsWith('\\end')))) break;
      // A leading sign belongs to its operand, so it takes no operator spacing.
      const sign = out.w === 0 && (this.s.startsWith('-') || this.s.startsWith('+')) ? this.s.slice(0, 1) : '';
      const big = /^\\(int|iint|oint|sum|prod)/.test(this.s);
      let item: Row;
      let limits = false;
      if (sign !== '') {
        this.s = this.s.slice(1);
        item = glyph(sign, f, false);
      } else {
        const atom = this.atom(f, depth);
        item = atom.row;
        limits = atom.limits;
      }
      if (this.take('\\nolimits')) limits = false;
      else if (this.take('\\limits')) limits = true;
      let sup: Row | undefined;
      let sub: Row | undefined;
      for (;;) {
        if (this.take('^')) sup = this.atom(Math.max(f * 0.7, 6), depth).row;
        else if (this.take('_')) sub = this.atom(Math.max(f * 0.7, 6), depth).row;
        else break;
      }
      if (sup !== undefined || sub !== undefined) item = item.scripts(sup, sub, limits, f);
      // A thin space keeps a large operator and its bounds off the operand.
      if (big) item.w += f * 0.17;
      out.put(out.w, 0, item);
    }
    return out;
  }

  /** One operand; `limits` says that its bounds go above and below it. */
  atom(f: number, depth: number): { row: Row; limits: boolean } {
    if (depth >= 48) {
      this.s = '';
      return { row: new Row(), limits: false };
    }
    const d = depth + 1;
    const escaped = this.s.trimStart().startsWith('\\');
    const name = this.token();
    if (name === 'sum' || name === 'prod' || name === 'int' || name === 'iint' || name === 'oint' || name === 'lim') {
      // Integrals carry their bounds at the side, sums and limits above and below.
      return { row: glyph(symbol(name), name === 'lim' ? f : 1.55 * f, false), limits: !name.endsWith('int') };
    }
    return { row: this.item(name, escaped, f, d), limits: false };
  }

  item(name: string, escaped: boolean, f: number, d: number): Row {
    switch (name) {
      case '{': {
        if (escaped) break;
        const group = this.row(f, d, '}');
        this.take('}');
        return group;
      }
      case 'frac': case 'dfrac': case 'tfrac': {
        const size = Math.max(f * (name === 'dfrac' ? 1 : name === 'tfrac' ? 0.7 : 0.85), 6);
        const over = this.atom(size, d).row;
        return fraction(over, this.atom(size, d).row, f);
      }
      case 'sqrt': {
        let index: Row | undefined;
        if (this.take('[')) {
          index = this.row(f * 0.55, d, ']');
          this.take(']');
        }
        return radical(index, this.atom(f, d).row, f);
      }
      case 'left': {
        const left = this.delimiter();
        const body = this.row(f, d, '\\right');
        const right = this.take('\\right') ? this.delimiter() : '.';
        return surround(body, left, right, f);
      }
      case 'begin': return this.matrix(f, d);
      case 'text': case 'mathrm': return glyph(this.raw(), f, false);
      case 'mathbb': return glyph(Array.from(this.raw(), blackboard).join(''), f, false);
      case '!': // Negative space is not drawn.
        if (escaped) return new Row();
        break;
      case ',': case ';': case ':': case 'quad': case 'qquad':
        if (escaped) return space(f * (name === 'quad' ? 1 : name === 'qquad' ? 2 : 0.2));
        break;
    }
    const t = symbol(name);
    if (escaped && t === name && name.length > 1 && !KNOWN_WORDS.has(name) && this.error === '') this.error = `Unknown command \\${name}`;
    const italic = (Array.from(t).length === 1 && /^\p{Lowercase}/u.test(t)) || (!escaped && /^\p{Alphabetic}/u.test(t));
    const g = glyph(t, f, italic);
    const gap = SPACED.has(t) ? f * 0.18 : NAMED.has(t) ? f * 0.09 : 0;
    if (gap === 0) return g;
    const padded = new Row();
    padded.put(gap, 0, g);
    padded.w += gap;
    return padded;
  }

  matrix(f: number, d: number): Row {
    const env = this.raw();
    const rows: Row[][] = [];
    const widths: number[] = [];
    for (;;) {
      const cells: Row[] = [];
      for (;;) {
        const cell = this.row(f, d, '&');
        const j = cells.length;
        if (j === widths.length) widths.push(0);
        widths[j] = Math.max(widths[j]!, cell.w);
        cells.push(cell);
        if (!this.take('&')) break;
      }
      rows.push(cells);
      if (!this.take('\\\\')) break;
    }
    if (this.take('\\end')) this.raw();
    const out = new Row();
    let y = 0;
    for (const cells of rows) {
      let up = 0;
      for (const cell of cells) up = Math.max(up, cell.up);
      y += up;
      let x = 0;
      cells.forEach((cell, j) => {
        const w = widths[j]!;
        // An aligned block goes right and left in turn, so that what follows each `&` stands in one column.
        const pad = env === 'cases' ? 0 : /^align(ed|\*?)$/.test(env) ? (j % 2 === 0 ? w - cell.w : 0) : (w - cell.w) / 2;
        out.put(x + pad, y, cell);
        x += w + f * 0.7;
      });
      y = out.down + f * 0.35;
    }
    const body = new Row();
    body.put(0, -out.down / 2 - f * 0.25, out);
    switch (env) {
      case 'pmatrix': return surround(body, '(', ')', f);
      case 'bmatrix': return surround(body, '[', ']', f);
      case 'Bmatrix': return surround(body, '{', '}', f);
      case 'vmatrix': return surround(body, '|', '|', f);
      case 'cases': return surround(body, '{', '.', f);
      default: return body;
    }
  }
}

// Three decimals with halves to even, as the Rust version printed them. Only an odd number of 16ths is exactly half way.
function fixed3(x: number): string {
  if (!Number.isInteger(x * 16) || x * 16 % 2 === 0) return x.toFixed(3);
  const low = Math.floor(x * 1000);
  return ((low + Math.abs(low % 2)) / 1000).toFixed(3);
}

export function layoutLatex(source: string): MathLayout {
  const parser = new Parser(source);
  const row = parser.row(20, 0, '');
  const body = new Row();
  body.put(2, row.up + 2, row);
  const paths: MathPath[] = body.lines.map(line => ({
    d: line.path.map(p => `${p.cmd}${fixed3(p.x)} ${fixed3(p.y)}`).join(''),
    strokeWidth: line.width,
  }));
  return { width: body.w + 2, height: body.down + 2, error: parser.error, glyphs: body.glyphs, paths };
}
