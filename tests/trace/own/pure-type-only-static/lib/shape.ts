console.log("shape evaluated");

function base(): number { return 2; }
export const BASE = base();

export class Shape {
  static count = 0;
  static label: string = "shape#" + BASE;
  area(): number { return BASE + Shape.count; }
}
Shape.count = 3;
