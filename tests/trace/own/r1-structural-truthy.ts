function truth(x: { readonly length: number }): boolean { return !!x; }
console.log(truth(""), truth("x"), truth([]));
