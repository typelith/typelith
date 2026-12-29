// Nested try blocks and exceptions thrown from catch and finally.
function run(mode: number): string {
  const trace: string[] = [];
  try {
    try {
      trace.push("inner-try");
      if (mode === 1) throw new Error("one");
      if (mode === 2) throw new RangeError("two");
    } catch (e) {
      trace.push("inner-catch");
      if (e instanceof RangeError) throw new TypeError("from-catch");
    } finally {
      trace.push("inner-finally");
      if (mode === 3) throw new Error("from-finally");
    }
    trace.push("after-inner");
  } catch (e) {
    trace.push(`outer-catch:${e instanceof Error ? e.message : "?"}`);
  }
  return trace.join(",");
}
for (let m = 0; m <= 3; m++) console.log(m, run(m));
