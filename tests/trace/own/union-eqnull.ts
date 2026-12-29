// `== null` / `!= null` match both null and undefined.
function check(x: string | null | undefined): string {
  if (x == null) return "nullish";
  return `value:${x}`;
}
console.log(check(null), check(undefined), check(""), check("a"));
const vals: (number | null | undefined)[] = [0, null, undefined, NaN, 5];
for (const v of vals) {
  console.log(v, v == null, v != null, v === null, v === undefined);
}
class Holder {
  item: string | null = null;
}
const h = new Holder();
console.log(h.item == null);
h.item = "x";
console.log(h.item != null, h.item);
