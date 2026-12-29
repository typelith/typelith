// Integer-like keys inserted into a dictionary: ascending, descending, random, mixed with string keys
const asc: Record<string, number> = {};
for (let i = 0; i < 50; i++) asc[String(i)] = i;
console.log(Object.keys(asc).slice(0, 5).join(), Object.keys(asc).slice(-3).join());
const desc: Record<string, number> = {};
for (let i = 49; i >= 0; i--) desc[String(i)] = i;
console.log(Object.keys(desc).join());
const mix: Record<string, number> = {};
for (let i = 0; i < 30; i++) { mix["s" + i] = i; mix[String((i * 13) % 31)] = i; }
console.log(Object.keys(mix).join());
delete mix["13"]; delete mix["s5"]; delete mix["0"];
mix["13"] = -1; mix["4"] = -4; mix["s5"] = -5; mix["40"] = 40;
console.log(Object.keys(mix).join(), Object.values(mix).join());
const edge: Record<string, number> = { b: 1 };
edge["9"] = 9; edge["10"] = 10; edge["1e3"] = 1; edge["1000"] = 2; edge["4294967295"] = 3; edge["4294967294"] = 4; edge["-0"] = 5; edge["007"] = 6;
console.log(Object.keys(edge).join());
