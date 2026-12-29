// Ported to the Typelith TypeScript subset from are-we-fast-yet (benchmarks/JavaScript),
// commit 74306fec151070fd07157cefeacf19e7e0bcdc89. Algorithm unchanged; types added,
// `new Array(n).fill(x)` replaced by an explicit loop, and the harness replaced by a fixed
// iteration count that prints the verification result. See tests/trace/third_party/NOTICE.md.
//
// This code is derived from the SOM benchmarks, see AUTHORS.md file.
//
// Copyright (c) 2015-2016 Stefan Marr <git@stefan-marr.de>
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the 'Software'), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.

abstract class Benchmark<R> {
  innerBenchmarkLoop(innerIterations: number): boolean {
    for (let i = 0; i < innerIterations; i += 1) {
      if (!this.verifyResult(this.benchmark())) {
        return false;
      }
    }
    return true;
  }

  abstract benchmark(): R;

  abstract verifyResult(result: R): boolean;
}

function filledArray<T>(n: number, v: T): T[] {
  const a: T[] = [];
  for (let i = 0; i < n; i += 1) {
    a.push(v);
  }
  return a;
}

class Sieve extends Benchmark<number> {
  sieve(flags: boolean[], size: number): number {
    let primeCount = 0;

    for (let i = 2; i <= size; i += 1) {
      if (flags[i - 1]) {
        primeCount += 1;
        let k = i + i;
        while (k <= size) {
          flags[k - 1] = false;
          k += i;
        }
      }
    }
    return primeCount;
  }

  benchmark(): number {
    const flags = filledArray(5000, true);
    return this.sieve(flags, 5000);
  }

  verifyResult(result: number): boolean {
    return 669 === result;
  }
}

const bench = new Sieve();
console.log("Sieve", bench.innerBenchmarkLoop(5), bench.benchmark());
