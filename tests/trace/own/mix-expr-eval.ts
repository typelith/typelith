// A tokenizer and recursive-descent parser/evaluator for arithmetic with variables and functions.
type Token =
  | { kind: "num"; value: number }
  | { kind: "ident"; name: string }
  | { kind: "op"; op: string }
  | { kind: "eof" };

class Lexer {
  private pos = 0;
  constructor(private src: string) {}
  private isDigit(c: number): boolean {
    return c >= 48 && c <= 57;
  }
  private isAlpha(c: number): boolean {
    return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
  }
  tokens(): Token[] {
    const out: Token[] = [];
    while (this.pos < this.src.length) {
      const c = this.src.charCodeAt(this.pos);
      if (c === 32 || c === 9) {
        this.pos++;
      } else if (this.isDigit(c) || c === 46) {
        const start = this.pos;
        while (this.pos < this.src.length) {
          const d = this.src.charCodeAt(this.pos);
          if (!this.isDigit(d) && d !== 46) break;
          this.pos++;
        }
        out.push({ kind: "num", value: parseFloat(this.src.slice(start, this.pos)) });
      } else if (this.isAlpha(c)) {
        const start = this.pos;
        while (this.pos < this.src.length) {
          const d = this.src.charCodeAt(this.pos);
          if (!this.isAlpha(d) && !this.isDigit(d)) break;
          this.pos++;
        }
        out.push({ kind: "ident", name: this.src.slice(start, this.pos) });
      } else {
        const ch = this.src[this.pos]!;
        if ("+-*/%^(),=".includes(ch)) {
          out.push({ kind: "op", op: ch });
          this.pos++;
        } else {
          throw new SyntaxError(`unexpected '${ch}' at ${this.pos}`);
        }
      }
    }
    out.push({ kind: "eof" });
    return out;
  }
}

class Parser {
  private i = 0;
  constructor(private toks: Token[], private env: Map<string, number>) {}
  private peek(): Token {
    return this.toks[this.i]!;
  }
  private isOp(op: string): boolean {
    const t = this.peek();
    return t.kind === "op" && t.op === op;
  }
  private expect(op: string): void {
    if (!this.isOp(op)) throw new SyntaxError(`expected '${op}'`);
    this.i++;
  }
  statement(): number {
    const t = this.peek();
    const next = this.toks[this.i + 1];
    if (t.kind === "ident" && next !== undefined && next.kind === "op" && next.op === "=") {
      this.i += 2;
      const v = this.expr();
      this.env.set(t.name, v);
      return v;
    }
    const v = this.expr();
    if (this.peek().kind !== "eof") throw new SyntaxError("trailing input");
    return v;
  }
  expr(): number {
    let v = this.term();
    while (this.isOp("+") || this.isOp("-")) {
      const plus = this.isOp("+");
      this.i++;
      const r = this.term();
      v = plus ? v + r : v - r;
    }
    return v;
  }
  term(): number {
    let v = this.factor();
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
      const t = this.peek();
      this.i++;
      const r = this.factor();
      if (t.kind === "op" && t.op === "*") v *= r;
      else if (t.kind === "op" && t.op === "/") v /= r;
      else v %= r;
    }
    return v;
  }
  factor(): number {
    const base = this.unary();
    if (this.isOp("^")) {
      this.i++;
      return base ** this.factor();
    }
    return base;
  }
  unary(): number {
    if (this.isOp("-")) {
      this.i++;
      return -this.unary();
    }
    return this.primary();
  }
  primary(): number {
    const t = this.peek();
    if (t.kind === "num") {
      this.i++;
      return t.value;
    }
    if (t.kind === "ident") {
      this.i++;
      if (this.isOp("(")) {
        this.i++;
        const args: number[] = [];
        if (!this.isOp(")")) {
          args.push(this.expr());
          while (this.isOp(",")) {
            this.i++;
            args.push(this.expr());
          }
        }
        this.expect(")");
        return this.call(t.name, args);
      }
      const v = this.env.get(t.name);
      if (v === undefined) throw new ReferenceErrorLike(`unknown variable ${t.name}`);
      return v;
    }
    if (this.isOp("(")) {
      this.i++;
      const v = this.expr();
      this.expect(")");
      return v;
    }
    throw new SyntaxError("unexpected token");
  }
  private call(name: string, args: number[]): number {
    switch (name) {
      case "max":
        return args.reduce((a, b) => (b > a ? b : a), -Infinity);
      case "min":
        return args.reduce((a, b) => (b < a ? b : a), Infinity);
      case "sqrt":
        return Math.sqrt(args[0] ?? NaN);
      case "abs":
        return Math.abs(args[0] ?? NaN);
      default:
        throw new ReferenceErrorLike(`unknown function ${name}`);
    }
  }
}

class ReferenceErrorLike extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ReferenceError";
  }
}

const env = new Map<string, number>();
env.set("pi", 3.14159);
const lines = [
  "1 + 2 * 3",
  "(1 + 2) * 3",
  "2 ^ 3 ^ 2",
  "-2 ^ 2",
  "x = 10",
  "y = x * 2 + 1",
  "x * y - 7 % 4",
  "max(1, x, y, 3) + min(4, -1)",
  "sqrt(16) + abs(-2.5)",
  "pi * 2",
  "10 / 4",
  "1 / 0",
  "z + 1",
  "3 + ",
  "4 $ 4",
  "foo(1)",
  "((((1))))",
  "1.5 + .25",
];
for (const line of lines) {
  try {
    const toks = new Lexer(line).tokens();
    const v = new Parser(toks, env).statement();
    console.log(`${line} => ${v}`);
  } catch (e) {
    if (e instanceof Error) console.log(`${line} => ${e.name}: ${e.message}`);
  }
}
