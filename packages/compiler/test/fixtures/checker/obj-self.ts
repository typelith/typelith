// Object-literal methods and accessors whose `this` is the literal itself.
const account = {
  balance: 10,
  deposit(n: number): number {
    this.balance += n;
    return this.balance;
  },
  get doubled(): number {
    return this.balance * 2;
  },
  set reset(v: number) {
    this.balance = v;
  },
  later(): () => number {
    return () => this.balance;
  },
  plain(): string {
    return "no this";
  },
};

function make(start: number): { next(): number; inner(): number } {
  return {
    n: start,
    next(): number {
      this.n += 1;
      return this.n;
    },
    inner(): number {
      const o = { k: 5, get(): number { return this.k; } };
      return o.get() + this.n;
    },
  } as { n: number; next(): number; inner(): number };
}

const counters: { next(): number; inner(): number }[] = [];
for (let i = 0; i < 2; i++) counters.push(make(i * 10));
account.deposit(5);
account.reset = 1;
console.log(account.deposit(2), account.doubled, account.later()(), account.plain(), counters[0]!.next(), counters[1]!.inner());
