// Arrow functions capturing locals and parameters.
const base = 10;
const addBase = (x: number): number => x + base;
console.log(addBase(5), addBase(-10));
function makeAdder(n: number): (x: number) => number {
  return (x) => x + n;
}
const add3 = makeAdder(3);
const add7 = makeAdder(7);
console.log(add3(1), add7(1), add3(add7(0)));
function greeter(greeting: string): (name: string) => string {
  const punct = "!";
  return (name) => `${greeting}, ${name}${punct}`;
}
console.log(greeter("Hi")("Ann"), greeter("Yo")("Bob"));
const noCapture = (a: number, b: number): number => a * b;
console.log(noCapture(6, 7));
const block = (s: string): string => {
  const t = s + s;
  return t.toUpperCase();
};
console.log(block("ab"));
