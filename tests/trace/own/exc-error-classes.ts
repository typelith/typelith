// Error subclasses (ReferenceError, EvalError, URIError), the `cause` option,
// Error.prototype.toString, error constructors called without `new`, AggregateError.
const e1 = new Error("boom", { cause: 42 });
console.log(e1.cause, e1.toString(), new TypeError("t").toString(), new ReferenceError("r").name, new EvalError().toString(), new URIError("u").message);
console.log(Error("x").message, TypeError("y").name, RangeError().toString(), SyntaxError("s") instanceof SyntaxError, ReferenceError("q") instanceof Error);
console.log(String(new RangeError("rr")), `${new SyntaxError("ss")}`, Object.keys(e1), new Error("no cause").cause);
const inner = new TypeError("inner");
const outer = new Error("outer", { cause: inner });
console.log(outer.cause === inner, (outer.cause as Error).message);
class MyErr extends Error {
  code: number;
  constructor(code: number) {
    super("my " + code);
    this.name = "MyErr";
    this.code = code;
  }
}
const me = new MyErr(7);
console.log(me.toString(), me.code, me instanceof Error);
const agg = new AggregateError([1, "two"], "many");
console.log(agg.name, agg.message, agg.errors, agg.toString());
try {
  throw new URIError("bad uri");
} catch (e) {
  console.log(e instanceof URIError, e instanceof Error, (e as Error).name);
}
