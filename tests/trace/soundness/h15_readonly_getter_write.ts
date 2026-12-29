// Soundness probe h15_readonly_getter_write. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class C { get area(): number { return 3; } }
const o: { area: number } = new C();
try { o.area = 5; console.log("no throw", o.area); } catch (e) { console.log("threw"); }
