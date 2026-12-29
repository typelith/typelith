// Promise.all / allSettled / race / any take any iterable (generators, Sets, strings, user
// iterables); an iterator that throws rejects the result instead of throwing.
function* gen(): Generator<Promise<number> | number, void, unknown> {
  yield Promise.resolve(1);
  yield 2;
  yield Promise.resolve(3);
}
class Countdown {
  n: number;
  constructor(n: number) {
    this.n = n;
  }
  [Symbol.iterator](): Iterator<number> {
    let i = this.n;
    return {
      next(): IteratorResult<number> {
        if (i <= 0) return { done: true, value: undefined };
        i--;
        return { done: false, value: i + 1 };
      },
    };
  }
}
class Broken {
  [Symbol.iterator](): Iterator<number> {
    return {
      next(): IteratorResult<number> {
        throw new Error("next failed");
      },
    };
  }
}
async function main(): Promise<void> {
  const a = await Promise.all(gen());
  console.log("all gen", a.join(","));
  const b = await Promise.all(new Set([Promise.resolve("x"), "y"]));
  console.log("all set", b.join(","));
  const c = await Promise.all("abc");
  console.log("all string", c.join(","));
  const d = await Promise.allSettled(new Countdown(3));
  console.log("allSettled", d.map((r) => r.status).join(","));
  const e = await Promise.race(new Countdown(2));
  console.log("race", e);
  const f = await Promise.any(new Countdown(2));
  console.log("any", f);
  let threw = false;
  const p = Promise.all(new Broken());
  threw = !(p instanceof Promise);
  console.log("returned a promise", !threw);
  try {
    await p;
  } catch (err) {
    console.log("rejected:", (err as Error).message);
  }
  try {
    await Promise.race(new Broken());
  } catch (err) {
    console.log("race rejected:", (err as Error).message);
  }
}
main();
