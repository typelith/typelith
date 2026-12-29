// The first receiver check stays before arguments; zero-trip loops must not check a receiver.
interface HotShape { w: number; area(k: number): number; }
class HotBox implements HotShape {
  w = 2;
  area(k: number): number { return this.w * k; }
}
let hotEvents = '';
function hotArg(): number { hotEvents += 'arg;'; return 3; }
function hotIface(xs: HotShape[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) { const o = xs[i & 1]!; s += o.area(hotArg()) + o.w; }
  return s;
}
console.log(hotIface([new HotBox(), new HotBox()], 2), hotEvents);
class HotStack {
  items: number[] = [1, 2];
  at(i: number): number { return this.items[i]!; }
  set(i: number, n: number): void { this.items[i] = n; }
}
function hotStacks(a: HotStack | null, n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) { const b = a!; const j = i & 1; const v = b.at(j); b.set(j, v + 1); s += v; }
  return s;
}
console.log(hotStacks(new HotStack(), 8));
console.log(hotStacks(null, 0));
let hotAlias = new HotStack();
function hotReplace(): number { hotAlias.items = [7, 8]; return 0; }
function hotMutations(a: HotStack, n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += a.at(0);
    a.set(hotReplace(), 9);
    s += a.at(1);
    a.items.push(10);
    s += a.at(2);
    a.items.length = 1;
    a.items.push(4);
  }
  return s;
}
console.log(hotMutations(hotAlias, 3));
class HotChanging implements HotShape {
  w = 1;
  area(k: number): number { this.w += k; return this.w; }
}
console.log(hotIface([new HotChanging(), new HotBox()], 4));
