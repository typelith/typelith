// coroutines, Promise and timers all go through std (asyncStart / microtasks / lithrt_timer_start)
const log: string[] = [];
async function twice(x: number): Promise<number> {
  await null;
  return x * 2;
}
setTimeout(() => {
  log.push("timer");
  console.log(log.join(" "));
}, 0);
Promise.resolve(1).then((v) => log.push(`then ${v}`));
twice(21).then((v) => log.push(`async ${v}`));
log.push("sync");
