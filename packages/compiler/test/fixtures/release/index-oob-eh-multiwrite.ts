// The handler-shared local slot is widened to a Value slot (m4-legalize-rep step 1b); reads keep their declared type and checks.
// A multi-write local whose other branch stores an element read must still be the declared structural type where it is read
// (no TypeError at o.x), and element reads through ternary / optional chain / destructuring must not throw at the binding.
class Sub { x = 42; }
interface Row { id: number; name: string }
function t(label: string, f: () => unknown): void {
  try { console.log(label, f()); } catch (e) { console.log(label, "threw", (e as Error).name); }
}
const empty: Row[] = [];
t("A multi-write not taken", () => {
  const subs: Sub[] = [new Sub()];
  let o: { x: number } = { x: 7 };
  try { if (subs.length > 5) o = subs[0]!; } finally {}
  return o.x;
});
t("B multi-write taken", () => {
  const subs: Sub[] = [new Sub()];
  let o: { x: number } = { x: 7 };
  try { if (subs.length > 0) o = subs[0]!; } finally {}
  return o.x;
});
t("C number slot not taken", () => {
  const nums: number[] = [];
  let x: number = 5;
  try { if (nums.length > 0) x = nums[0]!; } finally {}
  return x + 1;
});
t("D ternary", () => {
  const a: Row[] = [], b: Row[] = [];
  let n = 0;
  for (const m of [1, 2]) { try { const p = m > 1 ? a[0] : b[0]; if (p === undefined) n += m; } catch (e) { throw e; } }
  return n;
});
t("E optional chain", () => {
  const a: Row[] | undefined = empty;
  let n = 0;
  for (const m of [1, 2]) { try { const p = a?.[0]; if (p === undefined) n += m; } catch (e) { throw e; } }
  return n;
});
t("F destructuring", () => {
  const a: Row[] = [];
  let n = 0;
  for (const m of [1, 2]) { try { const [p] = a; if (p === undefined) n += m; } catch (e) { throw e; } }
  return n;
});
t("G use after ternary read", () => {
  const a: Row[] = [];
  let n = 0;
  for (const m of [1]) { try { const p = m > 0 ? a[0] : a[1]; n += p!.id; } catch (e) { throw e; } }
  return n;
});
