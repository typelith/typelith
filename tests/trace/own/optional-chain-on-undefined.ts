// An optional chain on a value that is never anything but undefined or null leaves at once.
async function main(): Promise<void> {
  console.log(undefined?.[await Promise.reject(new Error("unreachable"))]);
  console.log(null?.[0], undefined?.[0]?.[1]);
  let calls = 0;
  function nothing(): undefined { calls++; return undefined; }
  console.log(nothing()?.[0], calls);
  let x: number[] | undefined = undefined;
  const fill = () => { x = [4]; };
  fill();
  console.log(x?.[0]);
}
main();
