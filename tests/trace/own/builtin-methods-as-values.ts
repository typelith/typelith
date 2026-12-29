// Static built-in methods used as function values (Math.sin, Number.parseFloat, console.log).
function derivative(f: (x: number) => number, dx: number): (x: number) => number {
  return (x: number): number => (f(x + dx) - f(x)) / dx;
}
console.log(Math.abs(derivative(Math.sin, 0.0001)(0) - 1) < 0.001);
const fns: ((x: number) => number)[] = [Math.floor, Math.sqrt, Math.abs];
console.log(fns.map((f) => f(-2.5 * -4)));
const log = console.log;
log("via alias", [3, 1, 2].map(Math.sqrt).length);
console.log(["1", "2.5"].map(Number.parseFloat));
