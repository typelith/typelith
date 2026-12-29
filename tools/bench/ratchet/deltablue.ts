// Original DeltaBlue-style chain and projection workload. A stronger edit
// overrides a weak stay. Replan on each edit, then reuse the directed plan.
class Variable {
  value = 0;
  strength = 0;
  edges: Constraint[] = [];
}
class Constraint {
  source: Variable;
  dest: Variable;
  scale: Variable;
  offset: Variable;
  forward = true;
  constructor(a: Variable, b: Variable, scale: Variable, offset: Variable) {
    this.source = a;
    this.dest = b;
    this.scale = scale;
    this.offset = offset;
    a.edges.push(this);
    b.edges.push(this);
  }
  execute(): void {
    if (this.forward) this.dest.value = this.source.value * this.scale.value + this.offset.value;
    else this.source.value = (this.dest.value - this.offset.value) / this.scale.value;
  }
}
function edit(vars: Variable[], input: Variable, output: Variable): number {
  for (const v of vars) v.strength = 0;
  vars[0]!.strength = 1;
  input.strength = 2;
  const queue = [input];
  const plan: Constraint[] = [];
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!;
    for (const edge of v.edges) {
      const forward = edge.source === v;
      const next = forward ? edge.dest : edge.source;
      if (next.strength >= v.strength) continue;
      edge.forward = forward;
      next.strength = v.strength;
      queue.push(next);
      plan.push(edge);
    }
  }
  if (plan.length !== vars.length - 1) throw new Error("incomplete constraint plan");
  let sum = 0;
  for (let i = 0; i < 100; i++) {
    input.value = 1000 + i * 10;
    for (const edge of plan) edge.execute();
    sum += output.value;
  }
  return sum;
}
const one = new Variable();
one.value = 1;
const zero = new Variable();
const scale = new Variable();
scale.value = 10;
const offset = new Variable();
offset.value = 1000;
const first = new Variable();
const chain = [first];
for (let i = 0; i < 100; i++) {
  const next = new Variable();
  new Constraint(chain[i]!, next, one, zero);
  chain.push(next);
}
const projections = [new Variable()];
for (let i = 0; i < 100; i++) {
  const dest = new Variable();
  new Constraint(projections[0]!, dest, scale, offset);
  projections.push(dest);
}
let sum = 0;
for (let i = 1; i <= 10; i++) {
  sum += edit(chain, first, chain[100]!);
  sum += edit(projections, projections[0]!, projections[i]!);
  sum += edit(projections, projections[i]!, projections[0]!);
  offset.value += 10;
}
console.log(sum);
