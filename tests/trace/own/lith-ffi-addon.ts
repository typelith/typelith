// A failed load must throw before any export can be projected.
import { dlopen as open } from "lith:ffi";

interface Addon {
  hello(): string;
  self: Addon;
  visit(cb: (err: Error | null, data: Uint8Array) => void): void;
  run(x: number, y?: number): Promise<string>;
}

try {
  const addon = open<Addon>("./missing-lith-ffi-addon.node");
  console.log(addon.hello(), addon === addon.self);
} catch {
  console.log("addon load failed");
}
