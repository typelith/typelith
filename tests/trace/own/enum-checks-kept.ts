// @deviation: #1 — a cast to a numeric enum is checked for a number, one to a member or to an enum with strings for its values; JavaScript checks nothing
enum F { A = 1, B = 2 }
enum Mixed { N = 1, S = "s" }
enum Text { X = "x" }
function tried(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : "other"); }
}
const three: unknown = 3, text: unknown = "q";
tried("whole", () => three as F);
tried("whole, a string", () => text as F);
tried("member", () => three as F.A);
tried("mixed", () => three as Mixed);
tried("strings", () => text as Text);
