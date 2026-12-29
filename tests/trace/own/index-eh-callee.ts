type Fn = () => number;

function run(fns: Fn[]): number {
  for (const _ of [1]) {
    try {
      const f: Fn | undefined = fns[0];
      if (f !== undefined) return f();
    } catch { return -1; }
  }
  return 0;
}

async function runAsync(fns: Fn[]): Promise<number> {
  for (const _ of [1]) {
    try {
      const f: Fn | undefined = fns[0];
      await null;
      if (f !== undefined) return f();
    } catch { return -1; }
  }
  return 0;
}

async function main() {
  const cases: Fn[][] = [[], [() => 42], [() => { throw "boom"; }]];
  for (const fns of cases) console.log(run(fns), await runAsync(fns));
}
main();
