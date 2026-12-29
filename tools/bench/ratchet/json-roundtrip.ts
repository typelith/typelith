// Exercise the dynamic parser and writer together, including escape blocks,
// duplicate keys, a non-ASCII key, and numbers requiring decimal formatting.
const row = '{"id":42,"payload":"0123456789abcdef0123456789abcdef\\n\\t","π":[1.23e-8,3.141592653589793,null,true],"id":7}';
const input = "[" + (row + ",").repeat(63) + row + "]";
let total = 0;
for (let i = 0; i < 200; i++) {
  const result = JSON.stringify(JSON.parse(input));
  total += result.length;
  if (i === 0) console.log(result.slice(0, 120));
}
console.log(total);
