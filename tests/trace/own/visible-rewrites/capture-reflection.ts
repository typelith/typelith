// A closure copied for what it captures (release) is the same function: its name, length and own prototype stay.
type Handler = (...a: string[]) => string;
const jobs: ((n: number) => number)[] = [];
const handlers: Handler[] = [];
const plain: Function[] = [];
function register(x: number) {
  const p = { x };
  const add = (n: number) => p.x + n;
  jobs.push(add);
  const defaulted = (a: number, b = 2, c = 3) => p.x + a + b + c;
  plain.push(defaulted, function named(a: number, b: number) { return p.x + a + b; });
}
function use(prefix: string) {
  const opts = { prefix };
  handlers.push((err: string, req: string) => opts.prefix + "error:" + err + req);
  handlers.push((req: string) => opts.prefix + "plain:" + req);
}
register(10);
register(20);
use(">");
use("#");
for (const f of jobs) console.log(f.name, f.length, f(2));
for (const f of plain) console.log(f.name, f.length, Object.hasOwn(f, "prototype"));
for (const h of handlers) console.log(h.length === 2 ? h("E", "r") : h("r"));
