// Check both root wrappers and actual object/array holders in traversal order.
const input = { rows: [{ a: 1, b: 2 }] };
console.log(JSON.stringify(input, function (this: unknown, k, v) {
  if (k === "") console.log("replace root", (this as Record<string, unknown>)[""] === input);
  else if (k === "rows") console.log(k, this === input);
  else if (k === "0") console.log(k, this === input.rows);
  else console.log(k, this === input.rows[0]);
  return k === "a" ? (this as { b: number }).b : v;
}));

const result = JSON.parse('{"rows":[{"a":1,"b":2}]}', function (this: unknown, k, v) {
  if (k === "") console.log("revive root", (this as Record<string, unknown>)[""] === v);
  else if (k === "0") {
    const rows = this as unknown[];
    console.log(k, Array.isArray(rows), rows[0] === v);
    rows.push(3);
  } else console.log(k, (this as Record<string, unknown>)[k] === v);
  return k === "a" ? (this as { b: number }).b : v;
});
console.log(JSON.stringify(result));

const shrunk = JSON.parse("[1,2,3]", function (this: unknown, k, v) {
  if (k === "0") (this as unknown[]).length = 1;
  if (k === "2" && v === undefined) return 9;
  return v;
});
console.log(JSON.stringify(shrunk));
