// Capture-shape soundness negatives: a capture written after the closure was created, a capture from an open object, a closure
// that creates itself, more capture shapes than SHAPE_SPEC_CAP, and a slot patched after birth. Every result is Node's.
interface Props {
  id?: string | undefined;
  label?: string | undefined;
  n?: number | undefined;
  k0?: number; k1?: number; k2?: number; k3?: number; k4?: number; k5?: number; k6?: number; k7?: number; k8?: number;
}
const queue: (() => string)[] = [];
function later(f: () => string): void {
  queue.push(f);
}
function text(v: string | number | undefined): string {
  return v === undefined ? "-" : String(v);
}
function Show(p: Props): void {
  later(() => text(p.id) + " " + text(p.label) + ("n" in p ? " n=" + text(p.n) : ""));
}
// written after creation: the key is present when the closure runs
const grown: Props = { id: "grown" };
Show(grown);
grown.label = "added";
grown.n = 1;
// deleted after creation
const shrunk: Props = { id: "shrunk", label: "gone", n: 2 };
Show(shrunk);
delete shrunk.label;
delete shrunk.n;
// an open object: parsed at run time, assigned from another object
Show(JSON.parse('{"id":"json","n":3}') as Props);
Show(Object.assign({}, { label: "assigned" }) as Props);
// a closure that creates itself
function tree(p: Props, depth: number): () => string {
  return () => depth === 0 ? text(p.id) : text(p.label) + "(" + tree({ id: "leaf" + depth, label: p.label }, depth - 1)() + ")";
}
later(tree({ label: "t" }, 2));
// nine shapes at one closure, over SHAPE_SPEC_CAP
function Sum(p: Props): void {
  later(() => "sum " + ((p.k0 ?? 0) + (p.k1 ?? 0) + (p.k2 ?? 0) + (p.k3 ?? 0) + (p.k4 ?? 0) + (p.k5 ?? 0) + (p.k6 ?? 0) + (p.k7 ?? 0) + (p.k8 ?? 0)));
}
Sum({ k0: 1 });
Sum({ k1: 2 });
Sum({ k2: 3 });
Sum({ k3: 4 });
Sum({ k4: 5 });
Sum({ k5: 6 });
Sum({ k6: 7 });
Sum({ k7: 8 });
Sum({ k8: 9 });
// a recursive closure reads its own binding (patched after birth)
function countdown(p: Props): () => string {
  const step = (): string => (p.n ?? 0) <= 0 ? text(p.id) : (p.n = (p.n ?? 0) - 1, step());
  return step;
}
later(countdown({ id: "zero", n: 3 }));
for (const f of queue) console.log(f());
