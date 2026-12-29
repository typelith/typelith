// The relaxed budget of alloc.stack: at most 32 slots per object, at most 16 objects per frame, header words plus slots at most 128 words (1 KiB) in total.
// Covers: an object literal with 21 properties (22 slots) on the stack in a loop, fresh strings stored in its slots and read back;
// 12 small objects in one frame; 6 wide literals in one frame: the first 5 (5 × 23 = 115 words) go on the stack, the 6th exceeds the 128-word frame budget and stays on the heap, with the same result.

type W = {
  a0: number; a1: number; a2: number; a3: number; a4: number; a5: number; a6: number; a7: number; a8: number; a9: number;
  b0: number; b1: number; b2: number; b3: number; b4: number; b5: number; b6: number; b7: number; b8: number; b9: number;
  tag: string;
};

class P {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

function wideLoop(n: number): string {
  let sum = 0;
  let tags = "";
  for (let i = 0; i < n; i++) {
    // the inner loop runs before the literal: an object live across an inner loop stays on the heap (stackRanks)
    let garbage = 0;
    for (let k = 0; k < 50; k++) garbage += ("g" + k + i).length;
    const w: W = {
      a0: i, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
      b5: 15, b6: 16, b7: 17, b8: 18, b9: (i) * 2, tag: "w" + (i),
    };
    w.a5 = w.a0 + w.b9;
    w.tag = w.tag + ":" + garbage;
    sum += w.a0 + w.a1 + w.a2 + w.a3 + w.a4 + w.a5 + w.a6 + w.a7 + w.a8 + w.a9;
    sum += w.b0 + w.b1 + w.b2 + w.b3 + w.b4 + w.b5 + w.b6 + w.b7 + w.b8 + w.b9;
    if (i % 25 === 0) tags += w.tag + ";";
  }
  return sum + " " + tags;
}

function manySmall(k: number): number {
  const p0 = new P(k, 1), p1 = new P(k + 1, 2), p2 = new P(k + 2, 3), p3 = new P(k + 3, 4);
  const p4 = new P(k + 4, 5), p5 = new P(k + 5, 6), p6 = new P(k + 6, 7), p7 = new P(k + 7, 8);
  const p8 = new P(k + 8, 9), p9 = new P(k + 9, 10), pa = new P(k + 10, 11), pb = new P(k + 11, 12);
  p3.y = p0.x + pb.x;
  return p0.x * p0.y + p1.x * p1.y + p2.x * p2.y + p3.x * p3.y + p4.x * p4.y + p5.x * p5.y +
    p6.x * p6.y + p7.x * p7.y + p8.x * p8.y + p9.x * p9.y + pa.x * pa.y + pb.x * pb.y;
}

function sixWide(s: number): string {
  const w0: W = {
    a0: s, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s) * 2, tag: "w" + (s),
  };
  const w1: W = {
    a0: s + 1, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s + 1) * 2, tag: "w" + (s + 1),
  };
  const w2: W = {
    a0: s + 2, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s + 2) * 2, tag: "w" + (s + 2),
  };
  const w3: W = {
    a0: s + 3, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s + 3) * 2, tag: "w" + (s + 3),
  };
  const w4: W = {
    a0: s + 4, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s + 4) * 2, tag: "w" + (s + 4),
  };
  const w5: W = {
    a0: s + 5, a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8, a9: 9, b0: 10, b1: 11, b2: 12, b3: 13, b4: 14,
    b5: 15, b6: 16, b7: 17, b8: 18, b9: (s + 5) * 2, tag: "w" + (s + 5),
  };
  w5.a9 = w0.a0 + w1.a0 + w2.a0 + w3.a0 + w4.a0;
  return [w0.tag, w1.b9, w2.a5, w3.tag, w4.b0, w5.a9, w5.tag].join(",");
}

console.log(wideLoop(100));
console.log(manySmall(3), manySmall(-4));
console.log(sixWide(10));
