// Recursion: fibonacci, ackermann, mutual recursion, hanoi.
function fib(n: number): number {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
const fibs: number[] = [];
for (let i = 0; i <= 20; i++) fibs.push(fib(i));
console.log(fibs.join(" "));
function ack(m: number, n: number): number {
  if (m === 0) return n + 1;
  if (n === 0) return ack(m - 1, 1);
  return ack(m - 1, ack(m, n - 1));
}
console.log(ack(0, 0), ack(1, 2), ack(2, 3), ack(3, 3));
function isEven(n: number): boolean {
  return n === 0 ? true : isOdd(n - 1);
}
function isOdd(n: number): boolean {
  return n === 0 ? false : isEven(n - 1);
}
console.log(isEven(10), isOdd(7), isEven(7));
let moves = 0;
function hanoi(n: number, from: string, to: string, via: string): void {
  if (n === 0) return;
  hanoi(n - 1, from, via, to);
  moves++;
  if (n === 4) console.log("move disk 4", from, "->", to);
  hanoi(n - 1, via, to, from);
}
hanoi(6, "A", "C", "B");
console.log(moves);
function sumTo(n: number): number {
  return n === 0 ? 0 : n + sumTo(n - 1);
}
console.log(sumTo(1000));
