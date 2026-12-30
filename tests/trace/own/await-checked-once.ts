// The result of `await` is checked against its type at the await. What the program does with the value later, through any alias, is not
// checked against that type again.
async function pair(): Promise<[number, number]> { return [1, 2]; }

async function grown(): Promise<void> {
  const nums: number[] = await Promise.all([1, 2]);
  nums.push(3);
  console.log(nums[2], nums.length);

  const t = await pair();
  (t as number[]).push(3, 4);
  let sum = 0;
  for (const x of t) sum += x;
  console.log(sum, t.length as number, t.map(x => x * 2).join());

  const p: Promise<number[]> = pair();
  const list = await p;
  list.push(5);
  console.log(list.join());
}

async function kinds(): Promise<void> {
  const one = await Promise.resolve(1);
  const text = await Promise.resolve("two");
  const union: number | string = await (one > 0 ? Promise.resolve(3) : Promise.resolve("3"));
  const nothing = await Promise.resolve();
  const maybe = await Promise.resolve<number | undefined>(undefined);
  const plain = await 7;
  const tuple = await Promise.all([1, "b", true] as const);
  console.log(one + 1, text.length, union, nothing, maybe ?? "none", plain, tuple[1].toUpperCase(), tuple.length);
  let total = 0;
  for (let i = 0; i < 5; i++) total += await Promise.resolve(i);
  for await (const x of [Promise.resolve(10), 20]) total += x;
  console.log(total);
}

async function generic<T>(p: Promise<T>): Promise<T[]> { return [await p, await p]; }

async function settled(): Promise<void> {
  const results = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error("no"))]);
  console.log(results.map(r => r.status === "fulfilled" ? r.value : (r.reason as Error).message).join());
  console.log((await generic(Promise.resolve("g"))).join(), (await generic(Promise.resolve(1)))[1]! + 1);
}

// A wrong value is refused at the await, inside of its try, before anything uses it
async function wrong(): Promise<void> {
  const refused: boolean[] = [];
  for (const v of [1, "s", undefined]) {
    try {
      const t = await (Promise.resolve<unknown>(v) as Promise<[number, number]>);
      refused.push(typeof t[0] !== "number");
    } catch (e) { refused.push(e instanceof TypeError); }
  }
  console.log(refused.join());
}

async function main(): Promise<void> {
  await grown();
  await kinds();
  await settled();
  await wrong();
}
main();
