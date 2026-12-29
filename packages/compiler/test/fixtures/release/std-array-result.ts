function sliced(values: number[]): number[] {
  return values.slice(1);
}
const result: number[] = sliced([10, -2.5, 7.25]);
console.log(result[0]! + result[1]!);
