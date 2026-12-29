class Indexed {
  0 = 17;
}
function first(value: number[] | Indexed): number {
  return value[0];
}
console.log(first([31]), first(new Indexed()));
function overwrite(value: number[] | Indexed): number {
  value["0"] = 51;
  return value["0"];
}
console.log(overwrite([1]), overwrite(new Indexed()));
