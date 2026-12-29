class Temp {
  private c = 0;
  static count = 0;
  static #unit = "C";
  get celsius(): number {
    return this.c;
  }
  set celsius(v: number) {
    this.c = v;
    Temp.count++;
  }
  get fahrenheit(): number {
    return (this.c * 9) / 5 + 32;
  }
  static get unit(): string {
    return Temp.#unit;
  }
  static set unit(u: string) {
    Temp.#unit = u;
  }
}
const t = new Temp();
t.celsius = 10;
Temp.unit = "K";
console.log(t.celsius, t.fahrenheit, Temp.count, Temp.unit);
const box = {
  n: 2,
  get double(): number {
    return this.n * 2;
  },
  set double(v: number) {
    this.n = v / 2;
  },
};
box.double = 10;
console.log(box.n, box.double);
