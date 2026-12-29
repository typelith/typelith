// A receiver held in a reassignable binding is read before the right-hand side or the arguments that reassign it
// (ECMA-262: the member base is evaluated first): private setters, private method calls with spread arguments,
// spread arguments of method calls and a static tuple spread into a function held in a `let`.
class P {
  readonly tag: string;
  #v = 0;
  constructor(tag: string) { this.tag = tag; }
  set #x(n: number) { this.#v = n; }
  #add(a: number, b: number): number { return this.#v + a + b; }
  static poke(): string {
    const a = new P("a"), b = new P("b");
    let o = a;
    o.#x = (o = b, 5);
    let q = a;
    const pair: [number, number] = [1, 2];
    const r = q.#add(...(q = b, pair));
    return `${a.tag}=${a.#v} ${b.tag}=${b.#v} add=${r}`;
  }
}
console.log(P.poke());

class Acc {
  readonly items: number[] = [];
  put(...xs: number[]): number { for (const x of xs) this.items.push(x); return this.items.length; }
}
const first = new Acc(), second = new Acc();
let acc = first;
const triple: [number, number, number] = [7, 8, 9];
console.log(acc.put(...(acc = second, triple)), first.items.join(","), second.items.join(","));

function viaParam(target: Acc, other: Acc): string {
  target.put(...(target = other, triple));
  return `${first.items.length}/${second.items.length}`;
}
console.log(viaParam(first, second));
