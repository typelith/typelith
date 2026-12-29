function main(): void {
  const r: Record<string, number> = { z: 3, 10: 10, 2: 2 };
  const nums: Record<number, string> = { 5: 'five', 1: 'one', 2: 'two' };
  nums[3] = 'three';
  console.log(nums[1], nums['1'], Object.keys(nums).join(','));
  r.missing! += 2;
  r.another!++;
  console.log(r.missing, r.another);
}
main();
