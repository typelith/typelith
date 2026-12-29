// Several async functions interleaving through timers and microtasks.
function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
const log: string[] = [];
async function task(name: string, steps: number[]): Promise<string> {
  for (const ms of steps) {
    await sleepMs(ms);
    log.push(`${name}@${ms}`);
  }
  return name;
}
async function main(): Promise<void> {
  const winner = await Promise.race([task("A", [250, 250]), task("B", [10, 15])]);
  console.log("winner", winner);
  await sleepMs(600);
  console.log(log.join(" "));
  let shared = 0;
  const inc = async (): Promise<void> => {
    const before = shared;
    await null;
    shared = before + 1;
  };
  await Promise.all([inc(), inc(), inc()]);
  console.log("lost updates", shared);
}
main();
