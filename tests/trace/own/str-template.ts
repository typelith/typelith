// Template literals with expressions of various types.
const name = "World";
const n = 3;
const f = 2.5;
console.log(`Hello, ${name}!`);
console.log(`${n} + ${f} = ${n + f}`);
console.log(`${n > 2} ${n < 2} ${undefined} ${null}`);
console.log(`nested ${`inner ${n * 2}`} done`);
console.log(`${-0} ${NaN} ${1e21} ${0.1 + 0.2}`);
console.log(`multi
line`);
console.log(`\${escaped} \`tick\` \\`);
const items = ["a", "b"];
console.log(`${items.length} items: ${items.join("|")}`);
function tag(x: number): string {
  return `<${x}>`;
}
let out = "";
for (let i = 0; i < 4; i++) out += `${tag(i)}`;
console.log(out);
console.log(``.length, `${""}`.length, `${name}${name}`);
