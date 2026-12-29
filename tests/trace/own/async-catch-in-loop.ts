// try/catch inside loops with awaits, continue/break from catch and finally.
async function mayFail(i: number): Promise<number> {
  await null;
  if (i % 3 === 0) throw new Error(`fail ${i}`);
  return i;
}
async function main(): Promise<void> {
  const out: string[] = [];
  for (let i = 0; i < 8; i++) {
    try {
      const v = await mayFail(i);
      if (v === 5) break;
      out.push(`ok${v}`);
    } catch (e) {
      out.push((e as Error).message.replaceAll(" ", ""));
      if (i > 4) break;
      continue;
    } finally {
      out.push("f");
    }
    out.push("after");
  }
  console.log(out.join(" "));
  let attempts = 0;
  let result = "";
  while (true) {
    try {
      attempts++;
      if (attempts < 3) throw new Error("retry");
      result = await Promise.resolve(`succeeded after ${attempts}`);
      break;
    } catch {
      await new Promise<void>((r) => setTimeout(r, 1));
    }
  }
  console.log(result);
}
main();
