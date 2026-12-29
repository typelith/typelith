// Optional chaining on fields, methods and calls.
class Node2 {
  constructor(public value: number, public next: Node2 | null = null) {}
  describe(): string {
    return `node(${this.value})`;
  }
}
const chain = new Node2(1, new Node2(2, new Node2(3)));
console.log(chain.next?.value, chain.next?.next?.value, chain.next?.next?.next?.value);
console.log(chain.next?.next?.next?.next?.value);
let missing: Node2 | null = null;
function pick(n: number): Node2 | null {
  return n > 0 ? chain : null;
}
missing = pick(0);
console.log(missing?.value, missing?.describe(), pick(1)?.describe());
interface Cfg {
  db?: { host: string; port?: number };
  log?: (s: string) => string;
}
const c1: Cfg = { db: { host: "localhost" } };
const c2: Cfg = { log: (s) => `[${s}]` };
console.log(c1.db?.host, c1.db?.port, c2.db?.host, c2.db?.port ?? 5432);
console.log(c1.log?.("x"), c2.log?.("x"));
function maybeArr(n: number): number[] | undefined {
  return n > 0 ? [1, 2] : undefined;
}
const arr = maybeArr(1);
const none = maybeArr(0);
console.log(arr?.length, none?.length, arr?.[1], none?.[1]);
