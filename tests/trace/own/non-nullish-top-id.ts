function id(x: {}): {} { return x; }
function fromUnknown(x: unknown): {} { return id(x as {}); }
console.log(id(42), fromUnknown(42), id(false));
