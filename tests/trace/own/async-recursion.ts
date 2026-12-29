// Recursive async functions and async functions calling each other.
async function fib(n: number): Promise<number> {
  if (n < 2) return n;
  const a = await fib(n - 1);
  const b = await fib(n - 2);
  return a + b;
}
async function isEven(n: number): Promise<boolean> {
  if (n === 0) return true;
  return isOdd(n - 1);
}
async function isOdd(n: number): Promise<boolean> {
  if (n === 0) return false;
  return isEven(n - 1);
}
async function sumTo(n: number): Promise<number> {
  return n === 0 ? 0 : n + (await sumTo(n - 1));
}
async function main(): Promise<void> {
  console.log(await fib(15));
  console.log(await isEven(10), await isOdd(7), await isEven(3));
  console.log(await sumTo(200));
}
main();
