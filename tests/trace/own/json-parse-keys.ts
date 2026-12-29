// JSON.parse objects: key order (integer keys first), duplicate keys, Object.keys/values/entries.
const o = JSON.parse('{"b":1,"2":"two","a":3,"1":"one","b":5,"01":6,"4294967295":7,"4294967294":8}');
console.log(o);
console.log(Object.keys(o as object));
console.log(Object.values(o as object));
console.log(Object.entries(o as object));
console.log(JSON.stringify(o));
const many = JSON.parse('{"k0":0,"k1":1,"k2":2,"k3":3,"k4":4,"k5":5,"k6":6,"k7":7,"k8":8,"k9":9,"k10":10,"k3":33,"k11":11}');
console.log(JSON.stringify(many));
console.log(Object.keys(many as object).length);
