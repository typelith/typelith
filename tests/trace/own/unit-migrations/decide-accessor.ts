class Temp {
  private c = 0;
  get f(): number { return this.c * 9 / 5 + 32; }
  set f(v: number) { this.c = (v - 32) * 5 / 9; }
  get label(): string { return "t" + this.c; }
}
class Sub extends Temp {}
const t = new Temp();
t.f = 212;
console.log(t.f, t.label);
const s: Temp = new Sub();
s.f = 32;
console.log(s.f, s.label);
