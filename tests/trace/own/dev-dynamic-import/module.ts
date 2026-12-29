// Fixture. The separate dev-dynamic-import-mod entry also checks its initialization and exported main.
console.log("mod init");
export function main(): void {
  console.log("mod main");
}
export const answer = 42;
// The exported `let` (TSS1043) moved to dev-dynamic-import-export-let-probe.ts; the counter is module-local
// and read through an exported function, so the dynamic import() stays in the behaviour corpus.
let counter = 0;
export function getCounter(): number {
  return counter;
}
export function bump(n: number): number {
  counter += n;
  return counter;
}
export class Pt {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
  sum(): number { return this.x + this.y; }
}
export default function hello(name: string): string { return "hello " + name; }
