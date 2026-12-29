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

class TowersDisk {
  size: number;
  next: TowersDisk | null;
  constructor(size: number) {
    this.size = size;
    this.next = null;
  }
}

class Towers extends Benchmark<number> {
  piles: (TowersDisk | null)[];
  movesDone: number;
  constructor() {
    super();
    this.piles = [];
    this.movesDone = 0;
  }

  benchmark(): number {
    this.piles = filledArray<TowersDisk | null>(3, null);
    this.buildTowerAt(0, 13);
    this.movesDone = 0;
    this.moveDisks(13, 0, 1);
    return this.movesDone;
  }

  verifyResult(result: number): boolean {
    return 8191 === result;
  }

  pushDisk(disk: TowersDisk, pile: number): void {
    const top = this.piles[pile] ?? null;
    if (top !== null && disk.size >= top.size) {
      throw new Error("Cannot put a big disk on a smaller one");
    }

    disk.next = top;
    this.piles[pile] = disk;
  }

  popDiskFrom(pile: number): TowersDisk {
    const top = this.piles[pile] ?? null;
    if (top === null) {
      throw new Error("Attempting to remove a disk from an empty pile");
    }

    this.piles[pile] = top.next;
    top.next = null;
    return top;
  }

  moveTopDisk(fromPile: number, toPile: number): void {
    this.pushDisk(this.popDiskFrom(fromPile), toPile);
    this.movesDone += 1;
  }

  buildTowerAt(pile: number, disks: number): void {
    for (let i = disks; i >= 0; i -= 1) {
      this.pushDisk(new TowersDisk(i), pile);
    }
  }

  moveDisks(disks: number, fromPile: number, toPile: number): void {
    if (disks === 1) {
      this.moveTopDisk(fromPile, toPile);
    } else {
      const otherPile = 3 - fromPile - toPile;
      this.moveDisks(disks - 1, fromPile, otherPile);
      this.moveTopDisk(fromPile, toPile);
      this.moveDisks(disks - 1, otherPile, toPile);
    }
  }
}

const bench = new Towers();
console.log("Towers", bench.innerBenchmarkLoop(3), bench.benchmark());
