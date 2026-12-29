function main(): void {
  const numeric: Record<number, string> = { 3: 'three', 1: 'one', 2: 'two' };
  const { [1 + 1]: num, ...nums } = numeric;
  console.log(num, JSON.stringify(nums));
}
main();
