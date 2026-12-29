// A callback stored in an implicitly typed let keeps its arguments.
let resolve;
new Promise((r) => { resolve = r; }).then((v) => console.log(v));
resolve!(45);
