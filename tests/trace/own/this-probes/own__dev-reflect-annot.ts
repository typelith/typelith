// The dynamic-`this` probes split out of dev-reflect-annot.ts (a method read through Reflect.get and applied with a receiver);
import { reflect } from "lith:reflect";

class Q {
  x = 1;
  @reflect readonly r = 5;
  @reflect n = 1;
  @reflect s: string | null = "a";
  get g(): number { return this.x; }
  m(a: number, b: number): number { return a + b; } // only int arguments: an int32 signature, no generic entry
  @reflect m2(a: number, b: number): number { return a + b; }
  static k = 3;
  @reflect static readonly kr = 4;
}

function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}

const names = ["x", "r", "n", "s", "g", "m", "m2", "k", "kr"];
const key = (i: number): string => names[i] as string;
const q = new Q();
tryIt("get m2", () => Reflect.apply<number>(Reflect.get<unknown>(q, key(6)), q, [0.5, 0.25]));
