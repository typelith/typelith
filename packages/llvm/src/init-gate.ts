import type { InitGate } from "./llvm.ts";

// Single shared word across isolates: bit 0 is the process-wide TargetRegistry
// registration mutex, bit 1 is aarch64 ready, bit 2 is x86_64 ready.
export function createSharedGateBuffer(): SharedArrayBuffer {
  return new SharedArrayBuffer(8);
}

export function gateFrom(buffer: SharedArrayBuffer): InitGate {
  const cells = new Int32Array(buffer);
  return {
    once(arch: string, run: () => void): void {
      const doneBit = arch === "aarch64" ? 2 : arch === "x86_64" ? 4 : 0;
      if (doneBit === 0) throw new Error(`init gate: unknown architecture ${arch}`);
      // Bit 0 serializes all LLVMInitialize*Target* calls across architectures.
      for (;;) {
        const state = Atomics.load(cells, 0);
        if ((state & doneBit) !== 0) return;
        if ((state & 1) !== 0) {
          Atomics.wait(cells, 0, state, 1000);
          continue;
        }
        if (Atomics.compareExchange(cells, 0, state, state | 1) === state) break;
      }
      try {
        run();
      } catch (error) {
        Atomics.and(cells, 0, ~1);
        Atomics.notify(cells, 0);
        throw error;
      }
      Atomics.xor(cells, 0, doneBit | 1);
      Atomics.notify(cells, 0);
    },
  };
}
