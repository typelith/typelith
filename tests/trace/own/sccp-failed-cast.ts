// @deviation: #1 — A failed checked conversion throws TypeError (Node: null + 1 === 1); M3 marks the code after a conversion that always fails as unreachable
function f1(): string { let v: number | null = 1; v = null; try { return "" + ((v as unknown as number) + 1); } catch (e) { return "TE"; } }
console.log(f1());
