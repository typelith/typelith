// Ratchet probe 2: 16 same-slot shapes polymorphic property read.
interface HasV { v: number; }
class S0 implements HasV { v: number; a0: number; constructor(v: number) { this.v = v; this.a0 = 0; } }
class S1 implements HasV { v: number; a1: number; constructor(v: number) { this.v = v; this.a1 = 1; } }
class S2 implements HasV { v: number; a2: number; constructor(v: number) { this.v = v; this.a2 = 2; } }
class S3 implements HasV { v: number; a3: number; constructor(v: number) { this.v = v; this.a3 = 3; } }
class S4 implements HasV { v: number; a4: number; constructor(v: number) { this.v = v; this.a4 = 4; } }
class S5 implements HasV { v: number; a5: number; constructor(v: number) { this.v = v; this.a5 = 5; } }
class S6 implements HasV { v: number; a6: number; constructor(v: number) { this.v = v; this.a6 = 6; } }
class S7 implements HasV { v: number; a7: number; constructor(v: number) { this.v = v; this.a7 = 7; } }
class S8 implements HasV { v: number; a8: number; constructor(v: number) { this.v = v; this.a8 = 8; } }
class S9 implements HasV { v: number; a9: number; constructor(v: number) { this.v = v; this.a9 = 9; } }
class S10 implements HasV { v: number; a10: number; constructor(v: number) { this.v = v; this.a10 = 10; } }
class S11 implements HasV { v: number; a11: number; constructor(v: number) { this.v = v; this.a11 = 11; } }
class S12 implements HasV { v: number; a12: number; constructor(v: number) { this.v = v; this.a12 = 12; } }
class S13 implements HasV { v: number; a13: number; constructor(v: number) { this.v = v; this.a13 = 13; } }
class S14 implements HasV { v: number; a14: number; constructor(v: number) { this.v = v; this.a14 = 14; } }
class S15 implements HasV { v: number; a15: number; constructor(v: number) { this.v = v; this.a15 = 15; } }
const items: HasV[] = [
  new S0(1), new S1(2), new S2(3), new S3(4), new S4(5), new S5(6), new S6(7), new S7(8),
  new S8(9), new S9(10), new S10(11), new S11(12), new S12(13), new S13(14), new S14(15), new S15(16),
];
let sum = 0;
for (let r = 0; r < 100000; r++) for (let i = 0; i < 16; i++) sum += items[i]!.v;
console.log(sum);
