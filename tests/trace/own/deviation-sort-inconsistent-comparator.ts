// @deviation: #73 — a comparator without an order gives another arrangement than in Node
// Never negative: the specification leaves the order to the implementation. Node keeps [3, 1, 2].
console.log([3, 1, 2].sort((x, y) => (x > y ? 1 : 0)).join());
console.log([3, 1, 2].toSorted((x, y) => (x > y ? 1 : 0)).join());
console.log([5, 3, 4, 1, 2].sort((x, y) => (x > y ? 1 : 0)).join());
// A comparator that answers all three cases gives the same result, and equal elements keep their order.
console.log([5, 3, 4, 1, 2].sort((x, y) => (x > y ? 1 : x < y ? -1 : 0)).join());
console.log(["b1", "a1", "b2", "a2"].sort((x, y) => x.charCodeAt(0) - y.charCodeAt(0)).join());
