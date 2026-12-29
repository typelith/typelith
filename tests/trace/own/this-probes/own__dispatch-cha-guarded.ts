// The dynamic-`this` probes split out of dispatch-cha-guarded.ts (a method read as a function value);
interface Greeter {
  greet(n: string): string;
}
class Hello implements Greeter {
  greet(n: string): string {
    return "hello " + n;
  }
}
const lit: Greeter = { greet: (n: string): string => "hi " + n };
const gs: Greeter[] = [new Hello(), lit];
for (const g of gs) console.log(g.greet("ts"));
const f = gs[0]!.greet;
console.log(typeof f);
export {};
