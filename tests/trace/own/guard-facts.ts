// Guard facts must remain scoped to a value and path; array headers expire on mutation.
class GuardBase { value: number = 3; }
class GuardChild extends GuardBase { extra: number = 7; }
class GuardHolder { items: number[] = [10, 20, 30]; }
function guardRead(x: unknown, take: boolean): number {
  let n = 0;
  if (take && x instanceof GuardChild) n = x.extra;
  return n + (x as GuardBase).value;
}
function guardCasts(x: unknown): number {
  const n = (x as GuardChild).extra;
  return n + (x as GuardBase).value;
}
function guardReplace(h: GuardHolder): void { h.items = [40, 50]; }
function guardArrays(h: GuardHolder): number {
  let n = h.items[0]! + h.items[1]!;
  guardReplace(h);
  n += h.items[0]! + h.items[1]!;
  const a = h.items;
  for (let i = 0; i < 8; i++) {
    n += a[0]!;
    a.push(i + 100);
    n += a[a.length - 1]!;
  }
  a.length = 1;
  n += a[1] ?? 5;
  let b = a;
  n += b[0]!;
  b = [70, 80];
  n += b[1]!;
  return n;
}
console.log(guardRead(new GuardChild(), true), guardRead(new GuardBase(), false));
console.log(guardCasts(new GuardChild()));
console.log(guardArrays(new GuardHolder()));

function guardDiamond(a: number[], change: boolean): number {
  let n = a[0]!;
  if (change) { a.push(90); n += 1; } else n += 2;
  return n + a[1]!;
}
function guardClean(a: number[], yes: boolean): number {
  let n = a[0]!;
  if (yes) n += 1; else n += 2;
  return n + a[1]!;
}
console.log(guardDiamond([1, 2], true), guardDiamond([1, 2], false));
console.log(guardClean([1, 2], true), guardClean([1, 2], false));
