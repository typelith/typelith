// A static private field is not there before its element is defined: reading and writing it throw.
const log: string[] = [];
function attempt(tag: string, f: () => unknown): void {
  try { log.push(tag + " " + String(f())); } catch (e) { log.push(tag + " " + (e instanceof TypeError)); }
}
class C {
  static read() { return C.#x; }
  static write(v: number) { C.#x = v; return "written"; }
  static bump() { return C.#x++; }
  static viaThis() { return this.#x; }
  static call() { return C.#f(2); }
  static { attempt("read", C.read); attempt("write", () => C.write((log.push("value"), 3))); attempt("bump", C.bump); attempt("this", () => C.viaThis()); attempt("call", C.call); }
  static x = 1;
  static #x: number = (attempt("own initializer", C.read), 2);
  static #f = (n: number) => n * 2;
  static { attempt("read", C.read); attempt("write", () => C.write(5)); attempt("bump", C.bump); attempt("this", () => C.viaThis()); attempt("call", C.call); }
}
class Method {
  static { attempt("method", () => Method.#m()); }
  static #m() { return "there"; }
}
console.log(log.join("\n"));
console.log(C.x, C.read(), typeof Method);
export {};
