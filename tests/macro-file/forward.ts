import { total } from "./answer.ts" with { type: "macro" };
export class Slot {
  readonly name: string;
  readonly size: number;
  constructor(name: string);
  constructor(name: string, size: number);
  constructor(name: string, size: number = total(name)) { this.name = name; this.size = size; }
}
