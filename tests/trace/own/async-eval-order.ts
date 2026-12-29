// Operands evaluated before an await keep their JS evaluation order and values.
const log: string[] = [];
function t(name: string, v: number): number {
  log.push(name);
  return v;
}
async function a(name: string, v: number): Promise<number> {
  log.push(`${name}:start`);
  await null;
  log.push(`${name}:end`);
  return v;
}
async function main(): Promise<void> {
  let x = 1;
  const r1 = t("left", x) + (await a("right", 10));
  console.log(r1, log.join(" "));
  log.length = 0;
  const parts = [t("p0", 0), await a("p1", 1), t("p2", 2)];
  console.log(parts.join(","), log.join(" "));
  log.length = 0;
  const s = `${t("s0", 0)}-${await a("s1", 1)}-${t("s2", 2)}`;
  console.log(s, log.join(" "));
  log.length = 0;
  const bump = async (): Promise<number> => {
    x += 100;
    await null;
    return 1;
  };
  x = 1;
  const r2 = x + (await bump());
  console.log("x read before await:", r2, x);
  let total = 0;
  const add = async (k: number): Promise<void> => {
    total += await Promise.resolve(k);
  };
  await Promise.all([add(1), add(2), add(3)]);
  console.log("total", total);
  const o = { v: 1 };
  o.v = await a("assign", 5);
  console.log("member assign", o.v);
  const arr = [0, 0, 0];
  let i = 0;
  arr[i++] = await a("idx", 9);
  console.log("index assign", arr.join(","), i);
  console.log(Math.max(t("m0", 3), await a("m1", 8), t("m2", 5)), log.join(" "));
}
main();
