// JS own-key order on the unified Object (OrdinaryOwnPropertyKeys): canonical array indices first in ascending order,
// then the string keys in creation order — static keys of the literal first, keys added later after them.
const lit: { b: number; "2"?: number; a: number; "10"?: number; "1"?: number; z?: number; "01"?: number } = { b: 1, "2": 2, a: 3 };
lit.z = 4;
lit["10"] = 5;
lit["1"] = 6;
lit["01"] = 7;
console.log(Object.keys(lit), JSON.stringify(lit));
for (const k in lit) console.log(k);
console.log(Object.entries(lit));
delete lit["2"];
lit["2"] = 8;
console.log(Object.keys(lit), Object.values(lit));
const big: { "4294967295"?: number; "4294967294"?: number; x?: number } = {};
big.x = 1;
big["4294967295"] = 2;
big["4294967294"] = 3;
console.log(Object.keys(big));
