// FE-INDEX-1: an out-of-bounds element read bound to a local that is shared with a handler block (a loop with try / catch)
// is `undefined` as in Node (soundness.md §2 row `arr[i]` out of bounds: uses that do not unbox behave as in JS); it must not
// throw at the binding. Using it as its declared type (p.id) still throws TypeError (R1 / R1′ at the use, `E use` below).
interface Row { id: number; name: string }
function t(label: string, f: () => unknown): void {
  try { console.log(label, f()); } catch (e) { console.log(label, "threw", (e as Error).name); }
}
const empty: Row[] = [];
t("A ref loop-try", () => { let n = 0; for (const m of [1, 2]) { try { const p = empty[0]; if (p !== undefined) { if (p.name !== "x") throw new Error("bad"); continue; } n += m; } catch (e) { throw e; } } return n; });
t("B ref annotated", () => { let n = 0; for (const m of [1, 2]) { try { const p: Row | undefined = empty[0]; if (p === undefined) n += m; } catch (e) { throw e; } } return n; });
t("C number", () => { const a: number[] = []; let n = 0; for (const m of [1, 2]) { try { const p = a[0]; if (p === undefined) n += m; } catch (e) { throw e; } } return n; });
t("D string", () => { const a: string[] = []; let n = 0; for (let i = 0; i < 2; i++) { try { const p = a[0]; if (p === undefined) n += 1; } finally { n += 10; } } return n; });
t("E use", () => { let n = 0; for (const m of [1]) { try { const p = empty[0]; n += p!.id; } catch (e) { throw e; } } return n; });
t("F in bounds", () => { const a: Row[] = [{ id: 7, name: "x" }]; let n = 0; for (const m of [1, 2]) { try { const p = a[0]; if (p !== undefined) n += p.id; } catch (e) { throw e; } } return n; });
t("G reassigned", () => { const a: number[] = [4]; let n = 0; for (let i = 0; i < 3; i++) { let p = a[i]; try { if (p === undefined) p = -1; n += p; } catch (e) { throw e; } } return n; });
