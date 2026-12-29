// Callbacks invoked by user code and by library methods.
function each(xs: number[], cb: (x: number, i: number) => void): void {
  for (let i = 0; i < xs.length; i++) cb(xs[i]!, i);
}
let acc = "";
each([5, 6, 7], (x, i) => {
  acc += `${i}=${x};`;
});
console.log(acc);
function retry(times: number, op: (attempt: number) => boolean): number {
  for (let a = 1; a <= times; a++) if (op(a)) return a;
  return -1;
}
console.log(retry(5, (a) => a * a > 10), retry(3, () => false));
const events: string[] = [];
function on(name: string, handler: (payload: string) => void): () => void {
  return () => handler(`${name}!`);
}
const fire1 = on("click", (p) => events.push(p));
const fire2 = on("key", (p) => events.push(p.toUpperCase()));
fire1();
fire2();
fire1();
console.log(events.join(" "));
const sorted = [3, 1, 2].sort((a, b) => b - a);
console.log(sorted.join(""));
