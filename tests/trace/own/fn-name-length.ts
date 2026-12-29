// Function.prototype.name / length on declared functions; length on arrows and through
// function-typed values.
function add(a: number, b: number): number {
  return a + b;
}
function noArgs(): void {}
function withRest(first: string, ...rest: number[]): number {
  return rest.length + first.length;
}
function withOptional(a: number, b?: number): number {
  return b === undefined ? a : a + b;
}
console.log(add.name, add.length, noArgs.name, noArgs.length);
console.log(withRest.name, withRest.length, withOptional.length);
const arrow = (x: number, y: number, z: number): number => x + y + z;
console.log(arrow.length);
const fs: ((a: number, b: number) => number)[] = [add, (p: number, q: number): number => p * q];
for (const f of fs) console.log(f.length, f(3, 4));
const viaValue: (a: number, b: number) => number = add;
console.log(viaValue.name, `${viaValue.name}/${viaValue.length}`);
const nestedSelf = function recurse(n: number): number {
  const step = (): number => recurse(n - 1);
  return n === 0 ? 1 : n * step();
};
const holder = { member: (): number => 3 };
console.log(nestedSelf.name, nestedSelf(4), arrow.name, holder.member.name);
