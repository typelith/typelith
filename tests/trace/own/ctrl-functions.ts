// Function declarations: hoisting, nested functions, default parameters.
console.log(hoisted(4));
function hoisted(x: number): number {
  return helper(x) * 2;
  function helper(y: number): number {
    return y + 1;
  }
}
function greet(name: string, greeting: string = "Hello", punct?: string): string {
  return `${greeting}, ${name}${punct ?? "!"}`;
}
console.log(greet("Ada"));
console.log(greet("Bob", "Hi"));
console.log(greet("Cy", "Yo", "?"));
function outer(n: number): number {
  function inner(m: number): number {
    return m * m;
  }
  let s = 0;
  for (let i = 1; i <= n; i++) s += inner(i);
  return s;
}
console.log(outer(10));
function sum(...xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}
console.log(sum(), sum(1), sum(1, 2, 3, 4));
const square = function (x: number): number {
  return x * x;
};
console.log(square(9));
