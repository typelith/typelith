// Number theory loops: gcd, lcm, sieve, collatz.
function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}
console.log(gcd(48, 18), gcd(17, 5), gcd(0, 9), gcd(1071, 462));
console.log((12 * 18) / gcd(12, 18));
const N = 100;
const isPrime: boolean[] = [];
for (let i = 0; i <= N; i++) isPrime.push(i >= 2);
for (let i = 2; i * i <= N; i++) {
  if (!isPrime[i]) continue;
  for (let j = i * i; j <= N; j += i) isPrime[j] = false;
}
const primes: number[] = [];
for (let i = 0; i <= N; i++) if (isPrime[i]) primes.push(i);
console.log(primes.length, primes.join(","));
function collatz(n: number): number {
  let steps = 0;
  while (n !== 1) {
    n = n % 2 === 0 ? n / 2 : 3 * n + 1;
    steps++;
  }
  return steps;
}
let best = 0;
let bestN = 0;
for (let i = 1; i < 1000; i++) {
  const s = collatz(i);
  if (s > best) {
    best = s;
    bestN = i;
  }
}
console.log(bestN, best);
