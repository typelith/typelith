// Soundness probe r03. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const s = "abc" as unknown as number;
try { console.log(s.toFixed(1)); } catch (e) { console.log("threw " + String(e)); }
try { console.log([1].map(null as unknown as (x: number) => number).length); } catch (e) { console.log("threw " + String(e)); }
try { console.log([].map(null as unknown as (x: number) => number).length); } catch (e) { console.log("threw " + String(e)); }
const re = new RegExp("a", "g");
re.lastIndex = "1" as unknown as number;
console.log(re.test("aa"), re.lastIndex);
console.log(Math.max("3" as unknown as number, 2));
console.log([1, 2, 3].sort(null as unknown as undefined).join(","));
try { const z = (null as unknown as number[]); console.log(z.length, z.push(1)); } catch (e) { console.log("threw " + String(e)); }
