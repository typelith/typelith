// Optional callbacks and functions stored in fields.
class Emitter {
  private handlers: ((x: number) => void)[] = [];
  onDone?: (count: number) => void;
  on(h: (x: number) => void): void {
    this.handlers.push(h);
  }
  emit(x: number): void {
    for (const h of this.handlers) h(x);
    if (this.onDone !== undefined) this.onDone(this.handlers.length);
  }
}
const em = new Emitter();
let seen = 0;
em.on((x) => {
  seen += x;
});
em.on((x) => console.log("got", x));
em.emit(3);
em.onDone = (c) => console.log("done with", c);
em.emit(4);
console.log(seen);
function maybeCall(f: ((s: string) => string) | undefined, s: string): string {
  return f ? f(s) : "none";
}
console.log(maybeCall(undefined, "x"), maybeCall((s) => s + s, "x"));
const opt: { cb?: () => string } = {};
console.log(opt.cb?.() ?? "no cb");
