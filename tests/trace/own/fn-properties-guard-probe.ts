// Isolate declaration storage from expando access and callable invocation.
console.log("before");
function tagged(x: number): number { return x + 1; }
console.log("declaration");
tagged.tag = "ok";
console.log("property", tagged.tag);
console.log("call", tagged(1));
const plain: (x: number) => number = tagged;
console.log("alias", plain(2));
