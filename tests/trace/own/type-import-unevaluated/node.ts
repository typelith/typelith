import type { Geometry } from "./geometry.js";
import { TAG } from "./tag.js";

let _id = 0;

export class Node {
  readonly id: number = _id++;
  readonly tag: string = TAG;
  geometry(): Geometry | undefined { return undefined; }
  sizeOf(g: Geometry): number { return g.size + this.id; }
}
