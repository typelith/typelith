// async arrows and function expressions, expression bodies, async callbacks with map.
const square = async (x: number): Promise<number> => x * x;
const greet = async (name: string): Promise<string> => `hi ${await Promise.resolve(name)}`;
const named = async function twice(x: number): Promise<number> {
  return x <= 0 ? 0 : 2 + (await twice(x - 1));
};
async function main(): Promise<void> {
  console.log(await square(7));
  console.log(await greet("bob"));
  console.log(await named(4));
  const squares = await Promise.all([1, 2, 3, 4].map(async (x) => (await square(x)) + 1));
  console.log(squares.join(","));
  const log: string[] = [];
  await Promise.all(
    ["x", "y"].map(async (s, i) => {
      log.push(`start ${s}`);
      await new Promise<void>((r) => setTimeout(r, i === 0 ? 200 : 0));
      log.push(`end ${s}`);
    }),
  );
  console.log(log.join(", "));
}
main();
