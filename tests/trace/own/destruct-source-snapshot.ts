// A pattern keeps the original RHS even when an earlier target replaces its source local.
class SourceSnapshot {
  a: SourceSnapshot;
  constructor(public b: number) { this.a = this; }
}
function main(): void {
  let s = new SourceSnapshot(1);
  s.a = new SourceSnapshot(7);
  let x = 0;
  let y = 0;
  ({ b: x, a: s, b: y } = s);
  console.log(x, y, s.b);
  // The expression result is also the original source.
  let other = new SourceSnapshot(2);
  other.a = new SourceSnapshot(8);
  const original = other;
  const result = ({ a: other, b: y } = other);
  console.log(result === original, y, other.b);
}
main();
