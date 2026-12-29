// %j writes [Circular] only for a circular structure; other errors are the caller's.
const run = (value: unknown): void => {
  try { console.log("%j", value); } catch (e) { console.log(e instanceof Error, e === mine, (e as Error).name, (e as Error).message); }
};
const mine = new TypeError("mine");
const ring: Record<string, unknown> = { a: 1 };
ring["self"] = ring;
run(ring);
run(1n);
run({ deep: [{ toJSON: () => { throw mine; } }] });
const shared = { x: 1 };
run([shared, shared]);
run(undefined);
