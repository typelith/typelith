// Timers scheduling timers, with microtasks drained between timer callbacks.
const log: string[] = [];
function step(n: number): void {
  log.push(`step ${n}`);
  Promise.resolve().then(() => log.push(`micro after ${n}`));
  if (n < 4) setTimeout(() => step(n + 1), 1);
  else setTimeout(() => console.log(log.join("\n")), 0);
}
setTimeout(() => step(1), 0);
setTimeout(() => log.push("parallel timer"), 0);
