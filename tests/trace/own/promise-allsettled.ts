// Promise.allSettled reports every outcome in input order.
async function main(): Promise<void> {
  const rs = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error("no")), 3]);
  for (const r of rs) {
    if (r.status === "fulfilled") console.log("ok", r.value);
    else console.log("err", (r.reason as Error).message);
  }
  console.log(rs.length);
}
main();
