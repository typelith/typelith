console.log("a evaluated");
export class A {
  static count = 0;
  readonly n: number;
  constructor() { this.n = ++A.count; }
}
