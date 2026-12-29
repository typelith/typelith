let reads = 0;
const obj = {
  get first(): number { reads++; return 1; },
  set second(v: number) { reads += v; },
  get both(): number { throw new Error("inspection invoked getter"); },
  set both(v: number) { reads += v; },
};
console.log(obj);
console.log(reads);
