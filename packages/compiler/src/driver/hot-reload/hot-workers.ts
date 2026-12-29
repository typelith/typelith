import { splitDefKey, type DefKey } from "../../hir/ids.ts";
import type { MirInstance } from "../../mir/optimization/m3-instantiate.ts";

type Orders = readonly (readonly string[])[];

/** Worker entry numbers and initializer lists are baked into the running root. A
 * changed dependency order would let a future Worker enter code for which the
 * root never initialized globals, even if there are no live Workers today. */
export class WorkerReachability {
  private readonly root: Orders;
  private readonly modules = new Set<string>();

  constructor(orders: Orders) {
    this.root = orders;
    for (let i = 1; i < orders.length; i++) {
      for (const mod of orders[i]!) this.modules.add(mod);
    }
  }

  compatible(orders: Orders): boolean {
    if (orders.length !== this.root.length) return false;
    for (let i = 1; i < orders.length; i++) {
      const before = this.root[i]!, now = orders[i]!;
      if (before.length !== now.length || before.some((mod, j) => now[j] !== mod)) return false;
    }
    return true;
  }

  /** Count the actual published bodies, including callers recompiled in other
   * modules, and the declaring owner of every new image slot (including TDZ). */
  disjoint(orders: Orders, changed: readonly MirInstance[], globals: readonly string[]): boolean {
    if (!this.compatible(orders) || orders.length < 2 || this.root.some(order => order.length === 0)) return false;
    for (const inst of changed) if (this.modules.has(inst.module.moduleKey)) return false;
    for (const def of globals) if (this.modules.has(splitDefKey(def as DefKey).moduleKey)) return false;
    return true;
  }
}
