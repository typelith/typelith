// The brand of a static private field `#x` is installed on the constructor when the initializer of `static #x = …` runs (ECMA-262 ClassDefinitionEvaluation:
// static elements are DefineField-ed in source order). `#x in C` is false in static blocks / field initializers before it and true after; private methods and accessors
// are installed before any static element and are always true. Subclass constructors do not carry the parent's static brand.
const seen: string[] = [];

class C {
  static early = C.probe("early-field");
  static { seen.push("block-before " + (#x in C) + " " + (#m in C) + " " + (#acc in C)); }
  static #x = 1;
  static { seen.push("block-after " + (#x in C)); }
  static late = C.probe("late-field");
  static #y = C.probeY("y-own-init");
  static #m(): number { return 2; }
  static get #acc(): number { return 3; }
  static probe(tag: string): boolean {
    seen.push(tag + " " + (#x in C));
    return #x in C;
  }
  static probeY(tag: string): number {
    seen.push(tag + " " + (#y in C));
    return 4;
  }
  static has(o: object): boolean { return #x in o; }
  static total(): number { return C.#x + C.#y + C.#m() + C.#acc; }
}

class D extends C {}

for (const line of seen) console.log(line);
console.log(C.early, C.late, C.has(C), C.has(D), C.has({}), C.total());
