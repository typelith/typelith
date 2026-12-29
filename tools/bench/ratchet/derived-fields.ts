// Ratchet probe 1: derived-class scalar field loop (unboxed f64 slots).
class Base {
  x: number;
  y: number;
  constructor(x: number, y: number) { this.x = x; this.y = y; }
}
class Ball extends Base {
  vx: number;
  vy: number;
  constructor(x: number, y: number, vx: number, vy: number) {
    super(x, y);
    this.vx = vx;
    this.vy = vy;
  }
  step(): void {
    this.x += this.vx;
    this.y += this.vy;
    if (this.x > 500) { this.x = 500; this.vx = -this.vx; } else if (this.x < 0) { this.x = 0; this.vx = -this.vx; }
    if (this.y > 500) { this.y = 500; this.vy = -this.vy; } else if (this.y < 0) { this.y = 0; this.vy = -this.vy; }
  }
}
const balls: Ball[] = [];
for (let i = 0; i < 64; i++) balls.push(new Ball(i * 7.5, i * 5.25, 1.25 + (i % 5) * 0.5, -1.5 + (i % 7) * 0.5));
for (let r = 0; r < 10000; r++) for (let i = 0; i < balls.length; i++) balls[i]!.step();
let sum = 0;
for (let i = 0; i < balls.length; i++) sum += balls[i]!.x + balls[i]!.y;
console.log(sum.toFixed(4));
