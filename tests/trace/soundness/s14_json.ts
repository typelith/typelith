// Soundness probe s14_json. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const cases = ['{"a":1,"a":2}', '{"2":1,"1":2,"b":3,"0":4}', '"\\ud800"', '"\\u00e9\\n"', '[1,]', '{"a" 1}', '01', '-', '1.', '1e', '"abc', '"\\x"', 'tru', '[1 2]', ' ', '{"k":[{"z":null}]}',
  '{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7,"h":8,"i":9,"a":10}', '"\u0001"', '123456789012345678901234567890', '-0', '1E400'];
for (const c of cases) {
  try {
    const v: unknown = JSON.parse(c);
    console.log(JSON.stringify(v), typeof v);
  } catch (e) {
    console.log("ERR", (e as Error).message);
  }
}
const o = JSON.parse('{"x":"str"}') as { x: number };
console.log(o.x, typeof o.x, o.x + 1);
const arr = JSON.parse('[1,"2",null]') as number[];
console.log(arr[1], typeof arr[1], arr[2]);
