function firstOrFalse(nums: number[]): number | boolean | undefined {
  const p: number | undefined = nums[0];
  try {
    return p;
  } catch {
    return false;
  }
}
console.log(firstOrFalse([]));

function shared(nums: number[]): number | undefined {
  let p: number | undefined = nums.length + 0;
  if (nums.length > 1) return p;
  try {
    p = nums[0];
    return p;
  } catch {
    return undefined;
  }
}
console.log(shared([]), shared([42]));
