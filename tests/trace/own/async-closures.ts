// Closures capturing locals of an async function across awaits (shared boxes, per-iteration lets).
async function main(): Promise<void> {
  let count = 0;
  const bump = (): number => ++count;
  bump();
  await null;
  bump();
  console.log("count after awaits", count);
  count = 100;
  await Promise.resolve();
  console.log("closure sees write across await", bump());

  const fns: (() => number)[] = [];
  for (let i = 0; i < 3; i++) {
    await null;
    fns.push(() => i * 10);
  }
  console.log("per-iteration", fns.map((f) => f()).join(","));

  const label = "L";
  const later = (): Promise<string> =>
    new Promise((resolve) => setTimeout(() => resolve(`${label}:${count}`), 1));
  count = 7;
  console.log(await later());

  const results: string[] = [];
  const worker = async (name: string, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      await null;
      results.push(`${name}${i}`);
    }
  };
  await Promise.all([worker("a", 3), worker("b", 2)]);
  console.log(results.join(" "));

  function nestedDecl(): string {
    return `nested sees ${count}`;
  }
  await null;
  console.log(nestedDecl());
}
main();
