function outer(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) total += square(i);
  return total + twice(n);
  function square(x: number): number {
    return x * x;
  }
  function twice(x: number): number {
    return x * 2 + total * 0;
  }
}
function fact(n: number): number {
  function go(k: number, acc: number): number {
    return k <= 1 ? acc : go(k - 1, acc * k);
  }
  return go(n, 1);
}
console.log(outer(4), fact(5));
