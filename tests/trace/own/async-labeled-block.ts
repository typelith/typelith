// break out of a labeled block containing awaits; switch inside a loop with awaits.
async function find(xs: number[], target: number): Promise<string> {
  let where = "not found";
  search: {
    for (let i = 0; i < xs.length; i++) {
      const v = await Promise.resolve(xs[i]!);
      if (v === target) {
        where = `at ${i}`;
        break search;
      }
    }
    where += " (searched all)";
  }
  return where;
}
async function machine(input: string[]): Promise<string> {
  let state = "idle";
  const trace: string[] = [];
  for (const ev of input) {
    switch (state) {
      case "idle":
        if (ev === "start") state = await Promise.resolve("running");
        break;
      case "running":
        if (ev === "pause") {
          state = "paused";
          continue;
        }
        if (ev === "stop") state = "idle";
        break;
      default:
        await null;
        if (ev === "resume") state = "running";
    }
    trace.push(state);
  }
  return trace.join(">");
}
async function main(): Promise<void> {
  console.log(await find([4, 5, 6], 5));
  console.log(await find([4, 5, 6], 9));
  console.log(await machine(["start", "x", "pause", "resume", "stop", "start"]));
}
main();
