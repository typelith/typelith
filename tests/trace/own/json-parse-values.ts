// JSON.parse without a type argument: generic values, printed and re-serialized.
const texts = [
  "1", "-0", "3.25e2", "1E-7", " true ", "false", "null", '"str"', '"esc\\n\\t\\"\\\\\\/\\u0041\\u00e9"',
  "[]", "{}", "[1, [2, [3, [4]]]]", '{"a": {"b": {"c": {"d": 1}}}}', ' \t\n\r[ 1 , 2 ]\n',
  '{"k": [true, false, null], "n": -12.5e-3}', '"\\ud83d\\ude00"', '"\\ud800"',
];
for (const t of texts) {
  const v = JSON.parse(t);
  console.log(JSON.stringify(v), typeof v);
  console.log(v);
}
