// tools/bench.mjs: field reads and writes and method calls on class instances (a particle step over an array of objects).
class Vec {
  x: number;
  y: number;
  z: number;
  constructor(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  add(o: Vec): void {
    this.x += o.x;
    this.y += o.y;
    this.z += o.z;
  }
  dot(o: Vec): number {
    return this.x * o.x + this.y * o.y + this.z * o.z;
  }
}
class Particle {
  pos: Vec;
  vel: Vec;
  constructor(i: number) {
    this.pos = new Vec(i, i * 0.5, i * 0.25);
    this.vel = new Vec(0.01 * (i % 7), -0.02 * (i % 5), 0.03 * (i % 3));
  }
  step(): void {
    this.pos.add(this.vel);
    if (this.pos.x > 100) this.vel.x = -this.vel.x;
  }
}
const ps: Particle[] = [];
for (let i = 0; i < 1000; i++) ps.push(new Particle(i));
let energy = 0;
for (let round = 0; round < 3000; round++) {
  for (let i = 0; i < ps.length; i++) ps[i]!.step();
  energy += ps[round % ps.length]!.vel.dot(ps[(round * 7) % ps.length]!.pos);
}
console.log(energy.toFixed(6));
