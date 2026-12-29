// A non-inline reader, including a throwing path and allocation pressure
// before the last read of a caller-owned reference slot.
class Packet {
  tag: string;
  constructor(tag: string) { this.tag = tag; }
}
function read(n: number, p: Packet): string {
  if (n < 0) throw new Error(p.tag);
  let last = "";
  for (let i = 0; i < n; i++) last = "item" + i;
  // Keep the formatter above the inline budget even at a hot call site.
  switch (n) {
    case 0: return p.tag + "/empty";
    case 1: return p.tag + "/single";
    case 2: return p.tag + "/pair";
    case 3: return p.tag + "/triple";
    case 4: return p.tag + "/quad";
    case 5: return p.tag + "/five";
    case 6: return p.tag + "/six";
    case 7: return p.tag + "/seven";
    case 8: return p.tag + "/eight";
    case 9: return p.tag + "/nine";
    default: return p.tag + "/" + last;
  }
}
function run(n: number): string {
  const p = new Packet("packet" + n);
  try { return read(n, p); }
  catch { return "caught"; }
}
let previous = new Packet("first");
function exchange(p: Packet): Packet {
  const old = previous;
  previous = p;
  return old;
}
function identity(n: number): boolean {
  const p = new Packet("id" + n);
  return exchange(p) === p;
}
console.log(run(100000), run(-1), run(2));
console.log(identity(1), identity(2), previous.tag);
