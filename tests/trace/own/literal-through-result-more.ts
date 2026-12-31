// The same with generic classes, callbacks, contexts that say the type, and values that are really narrow.
type S = "idle" | "busy";
class Cell<T> {
  value: T | null = null;
  put(v: T): void { this.value = v; }
  fill(v: T) { this.value = null; this.put(v); return this.value; }
  get now() { return this.value; }
}
const cell = new Cell<number>();
console.log(cell.fill(3), cell.now);
class Task {
  state: S = "idle";
  retry = 0 as 0 | 1 | 2;
  start(): void { this.state = "busy"; this.retry = 2; }
  get status() { this.state = "idle"; this.start(); return this.state; }
  each() { this.state = "idle"; this.start(); return ["a", "b"].map(() => this.state); }
  sum() { this.retry = 0; this.start(); return [1, 2].reduce((all, n) => all + n, this.retry); }
  known(): S { this.state = "idle"; this.start(); return same(this.state); }
  annotated(): S { this.state = "idle"; this.start(); return this.state; }
  explicit() { this.state = "idle"; this.start(); return same<S>(this.state); }
  async wait() { this.state = "idle"; this.start(); return await Promise.resolve(this.state); }
  branch() { this.state = "idle"; this.start(); if (this.retry === 2) return "late"; return this.state; }
  recurse(n: number) { this.state = "idle"; this.start(); return n > 0 ? this.state : "end"; }
}
function same<T extends string>(x: T): T { return x; }
const t = (): Task => new Task();
console.log(t().status, t().each().join(), t().sum(), t().known(), t().annotated(), t().explicit(), await t().wait(), t().branch(), t().recurse(1), t().recurse(0));
// What is one value stays that value: the narrow type can be used where only it is allowed.
function pick() { return "only" as const; }
const only: "only" = pick();
class Fixed { readonly kind = "fixed" as const; read() { return this.kind; } }
const kind: "fixed" = new Fixed().read();
const picked = [1, 2].map(() => "x" as const), first: "x" | undefined = picked[0];
console.log(only, kind, first);
// A switch over a result that TypeScript takes for one value reaches the right case.
const seen: string = t().status;
switch (seen) { case "idle": console.log("wrong"); break; case "busy": console.log("right"); }
