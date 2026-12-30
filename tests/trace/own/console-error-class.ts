// The name of its class stands before the text of an error whose name is that of its base.
const show = (e: Error): void => {
  (e as unknown as { stack?: string }).stack = e.toString() + "\n    at x";
  console.log(e);
  console.log([e]);
};
class V extends Error {}
class NotFoundError extends Error {}
class W extends TypeError {}
class MyTypeError extends TypeError {}
class N extends Error { override name = "Nope"; }
class E2 extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Custom";
  }
}
for (const e of [new Error("bad"), new V("bad"), new V(), new NotFoundError("bad"), new W("bad"), new MyTypeError("bad"), new N("bad"), new E2("bad")]) show(e);
