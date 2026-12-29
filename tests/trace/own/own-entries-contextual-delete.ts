const o: { readonly a: number; b?: number } = {
  get a() { delete this.b; return 1; },
  b: 2,
};
console.log(JSON.stringify(Object.entries(o)));
