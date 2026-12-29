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

class Queens extends Benchmark<boolean> {
  freeMaxs: boolean[];
  freeRows: boolean[];
  freeMins: boolean[];
  queenRows: number[];
  constructor() {
    super();

    this.freeMaxs = [];
    this.freeRows = [];
    this.freeMins = [];
    this.queenRows = [];
  }

  benchmark(): boolean {
    let result = true;
    for (let i = 0; i < 10; i += 1) {
      result = result && this.queens();
    }
    return result;
  }

  verifyResult(result: boolean): boolean {
    return result;
  }

  queens(): boolean {
    this.freeRows = filledArray(8, true);
    this.freeMaxs = filledArray(16, true);
    this.freeMins = filledArray(16, true);
    this.queenRows = filledArray(8, -1);

    return this.placeQueen(0);
  }

  placeQueen(c: number): boolean {
    for (let r = 0; r < 8; r += 1) {
      if (this.getRowColumn(r, c)) {
        this.queenRows[r] = c;
        this.setRowColumn(r, c, false);

        if (c === 7) {
          return true;
        }

        if (this.placeQueen(c + 1)) {
          return true;
        }
        this.setRowColumn(r, c, true);
      }
    }
    return false;
  }

  getRowColumn(r: number, c: number): boolean {
    return this.freeRows[r]! && this.freeMaxs[c + r]! && this.freeMins[c - r + 7]!;
  }

  setRowColumn(r: number, c: number, v: boolean): void {
    this.freeRows[r] = v;
    this.freeMaxs[c + r] = v;
    this.freeMins[c - r + 7] = v;
  }
}

const bench = new Queens();
console.log("Queens", bench.innerBenchmarkLoop(5), bench.benchmark(), bench.queenRows.join(","));
