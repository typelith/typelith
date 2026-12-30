// Error.stack: an own property that is not listed and has the header of the first read. The names and places
// of the functions are checked by packages/std/test/error-frames.test.mjs.
const head = (e: Error): string => e.stack!.split("\n    at ")[0]!;

const plain = new Error("m");
console.log(Object.hasOwn(plain, "stack"), "stack" in plain, Object.keys(plain).length, JSON.stringify(plain), Object.keys({ ...plain }).length);
console.log(typeof plain.stack, head(plain), plain.stack === plain.stack);

// The header is that of the first read.
plain.message = "changed";
console.log(head(plain), String(plain));
const late = new Error("first");
late.message = "second";
late.name = "Late";
console.log(head(late));

class Named extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Named";
  }
}
class Field extends TypeError { override name = "Field"; }
class Deep extends Named {}
console.log([new Named("a"), new Field("b"), new Deep("c"), new Error(""), new Error("two\nlines"), new DOMException("d", "AbortError")].map(head).join("|"));

function make(): Error { return new Error("x"); }
const made = make();

// An assignment replaces it, also in a frozen object; a clone takes the text along.
const own = new Error("own");
own.stack = "mine";
console.log(own.stack, Object.keys(own).length, String(own));
const frozen = new Error("frozen");
Object.freeze(frozen);
console.log(head(frozen));
const copy = structuredClone(made);
console.log(copy.stack === made.stack, copy !== made);
(own as { stack?: string | undefined }).stack = undefined;
console.log(own.stack, Object.hasOwn(own, "stack"));

// What the engine throws has one too.
function check(run: () => unknown): string {
  try {
    run();
    return "nothing";
  } catch (e) {
    return (e as Error).stack!.split("\n    at ")[0]!.split(":")[0]!;
  }
}
console.log(check(() => JSON.parse("{")), check(() => "x".repeat(-1)), check(() => new Array(-1)), check(() => decodeURI("%")));
