// A member access on a union of instantiations of one generic class (setu port P-41): the union erases to the class
// in the decision view but its instantiations keep their arguments, so the access goes the union way.
// Before the fix the lowering crashed (`r.cls` undefined in memberCall).
type Wire<C extends string, D> = [D] extends [undefined] ? { error: C; message: string } : { error: C; detail: D; message: string };

class AppError<C extends string = string, D = unknown> extends Error {
  readonly code: C;
  readonly detail: D;
  constructor(code: C, detail: D) {
    super("failed: " + code);
    this.code = code;
    this.detail = detail;
  }
  get tagged(): string {
    return "#" + this.code;
  }
  toJSON(): Wire<C, D> {
    const body: { error: string; detail?: unknown; message: string } = { error: this.code, message: this.message };
    if (this.detail !== undefined) body.detail = this.detail;
    return body as Wire<C, D>;
  }
}

type Known = AppError<"a", undefined> | AppError<"b", { reason: string }> | AppError<"c", { retryAfter: string | undefined }>;

function isKnown(e: unknown): e is Known {
  return e instanceof AppError;
}

function classify(e: unknown): string {
  if (isKnown(e)) return JSON.stringify(e.toJSON()) + " " + e.code + " " + e.tagged + " " + e.message;
  return "unknown";
}

function detailOf(e: Known): unknown {
  return e.detail;
}

console.log(classify(new AppError("a", undefined)));
console.log(classify(new AppError("b", { reason: "r" })));
console.log(classify(new AppError("c", { retryAfter: undefined })));
console.log(classify(1));
const b: Known = new AppError("b", { reason: "why" });
console.log(JSON.stringify(detailOf(b)));
