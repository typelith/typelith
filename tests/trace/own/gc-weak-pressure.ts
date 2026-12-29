// @isolate: Keep the only path to the payload behind two ephemerons.
// Check job-local observables only, never the timing of a cleanup callback.
class Link {
  next: Link | null = null;
  id: number;
  constructor(id: number) { this.id = id; }
}

function connect(first: WeakMap<Link, Link>, second: WeakMap<Link, Link>, key: Link): void {
  const middle = new Link(41);
  const payload = new Link(42);
  payload.next = key;
  second.set(middle, payload);
  first.set(key, middle);
}

function churn(): number {
  let sum = 0;
  for (let i = 0; i < 300000; i++) {
    const a = new Link(i);
    const b = new Link(i + 1);
    a.next = b;
    b.next = a;
    const table = new WeakMap<Link, Link>();
    table.set(a, b);
    sum += table.get(a)!.next!.id;
  }
  return sum;
}

function check(): void {
  const first = new WeakMap<Link, Link>();
  const second = new WeakMap<Link, Link>();
  const key = new Link(40);
  const token = new Link(0);
  const registry = new FinalizationRegistry<number>(() => {});
  registry.register(key, 1, token);
  connect(first, second, key);
  const ref = new WeakRef(new Link(43));
  console.log(churn());
  const middle = first.get(key)!;
  const payload = second.get(middle)!;
  console.log(middle.id, payload.id, payload.next === key, ref.deref()!.id);
  console.log(registry.unregister(token), registry.unregister(token), first.delete(key), first.has(key));
}
check();
