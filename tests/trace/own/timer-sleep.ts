// sleep(ms) and setTimeout share Node's timer lists: equal delays run in creation order.
import { sleep } from "lith:process";
async function main(): Promise<void> {
  const order: string[] = [];
  setTimeout(() => order.push("timeout 10 (1st)"), 10);
  const s = sleep(10).then(() => order.push("sleep 10 (2nd)"));
  setTimeout(() => order.push("timeout 10 (3rd)"), 10);
  await s;
  await sleep(0);
  console.log(order.join(", "));
  for (let i = 0; i < 3; i++) await sleep(2);
  console.log("slept 3 times");
  const v = await Promise.race([sleep(300).then(() => "slow"), sleep(1).then(() => "fast")]);
  console.log(v);
  setTimeout(() => console.log("timeout 0"), 0);
  await sleep(0);
  console.log("sleep 0 after timeout 0");
}
main();
