// The caller passes its own private table, including from a hot replacement.
// Only the two integers in a place row scale with the number of source lines.
import { splitDefKey, type DefKey } from "../../hir/ids.ts";
import { BIRTH_REGISTER_ZCT } from "../../mir/ir/ops.ts";
import { CG_RAISE, CG_RAISE_AT, llGlobal } from "../ir/m5-mangle.ts";
import type { UnitBuilder } from "../ir/m5-unit.ts";

const PLACE = "{ i32, i32 }";
const NAMES = "{ ptr, ptr }";

export class ErrorSites {
  private readonly messages = new Map<string, number>(); // detour-ok: unit-local message IDs in emission order
  private readonly functions = new Map<string, { id: number; lines: Map<number, number> }>(); // detour-ok: intern DefKeys and their lines
  private readonly names: string[] = []; // detour-ok: emitted file and function pointer pairs
  private readonly places: string[] = []; // detour-ok: emitted place rows
  private readonly unitName: string;
  readonly table: string;

  constructor(unitName: string) {
    // COFF assigns named COMDATs even to private globals.
    this.unitName = unitName;
    this.table = llGlobal("lith_error_table." + unitName);
  }

  message(ref: string): number {
    const hit = this.messages.get(ref);
    if (hit !== undefined) return hit;
    const id = this.messages.size;
    this.messages.set(ref, id);
    return id;
  }

  place(unit: UnitBuilder, where: string, line: number): number {
    let fn = this.functions.get(where);
    if (!fn) {
      const { moduleKey } = splitDefKey(where as DefKey);
      // Keep the separator with the function, including an absent separator on a bare key.
      const file = unit.strConst(" @" + moduleKey);
      const name = unit.strConst(where.slice(moduleKey.length) + ":");
      fn = { id: this.names.length, lines: new Map<number, number>() }; // detour-ok: one place per line in this function
      this.functions.set(where, fn);
      this.names.push(`${NAMES} { ptr ${file}, ptr ${name} }`);
    }
    const hit = fn.lines.get(line);
    if (hit !== undefined) return hit;
    const id = this.places.length;
    fn.lines.set(line, id);
    this.places.push(`${PLACE} { i32 ${fn.id}, i32 ${line} }`);
    return id;
  }

  definitions(): string[] {
    if (!this.places.length) return [];
    const texts = llGlobal("lith_messages." + this.unitName);
    const places = llGlobal("lith_places." + this.unitName);
    const names = llGlobal("lith_names." + this.unitName);
    const messages = [...this.messages.keys()].map(ref => "ptr " + ref);
    return [
      `${texts} = private constant [${messages.length} x ptr] [${messages.join(", ")}]`,
      `${places} = private constant [${this.places.length} x ${PLACE}] [${this.places.join(", ")}]`,
      `${names} = private constant [${this.names.length} x ${NAMES}] [${this.names.join(", ")}]`,
      `${this.table} = private constant [3 x ptr] [ptr ${texts}, ptr ${places}, ptr ${names}]`,
    ];
  }
}

/** Called only after a guard failed and any pending exception was ruled out. */
export function emitLocatedRaise(unit: UnitBuilder): void {
  const { align, heapAddress } = unit.codec;
  const raise = unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"]);
  unit.define(CG_RAISE_AT, {
    ret: "void", params: ["ptr %iso", "i32 %kind", "ptr %table", "i32 %msg", "i32 %site"], linkage: "hidden", attrs: " cold noinline",
  }, `entry:
  %parts = alloca [4 x ptr], align ${align}
  %texts = load ptr, ptr %table, align ${align}
  %textp = getelementptr inbounds ptr, ptr %texts, i32 %msg
  %text = load ptr, ptr %textp, align ${align}
  %placesp = getelementptr inbounds ptr, ptr %table, i32 1
  %places = load ptr, ptr %placesp, align ${align}
  %place = getelementptr inbounds ${PLACE}, ptr %places, i32 %site
  %fn = load i32, ptr %place, align 4
  %linep = getelementptr inbounds ${PLACE}, ptr %place, i32 0, i32 1
  %line = load i32, ptr %linep, align 4
  %namesp = getelementptr inbounds ptr, ptr %table, i32 2
  %names = load ptr, ptr %namesp, align ${align}
  %pair = getelementptr inbounds ${NAMES}, ptr %names, i32 %fn
  %file = load ptr, ptr %pair, align ${align}
  %namep = getelementptr inbounds ${NAMES}, ptr %pair, i32 0, i32 1
  %name = load ptr, ptr %namep, align ${align}
  %heap = ${heapAddress}
  %number = uitofp i32 %line to double
  %digits = call ptr ${unit.useRt("lithrt_number_to_string")}(ptr %heap, double %number, i32 10, i32 ${BIRTH_REGISTER_ZCT})
  %ok = icmp ne ptr %digits, null
  br i1 %ok, label %join, label %oom
join:
  store ptr %text, ptr %parts, align ${align}
  %p1 = getelementptr inbounds ptr, ptr %parts, i32 1
  store ptr %file, ptr %p1, align ${align}
  %p2 = getelementptr inbounds ptr, ptr %parts, i32 2
  store ptr %name, ptr %p2, align ${align}
  %p3 = getelementptr inbounds ptr, ptr %parts, i32 3
  store ptr %digits, ptr %p3, align ${align}
  %full = call ptr ${unit.useRt("lithrt_string_concat_n")}(ptr %heap, ptr %parts, i32 4, i32 ${BIRTH_REGISTER_ZCT})
  %complete = icmp ne ptr %full, null
  br i1 %complete, label %throw, label %oom
throw:
  tail call void ${raise}(ptr %iso, i32 %kind, ptr %full)
  ret void
oom:
  call void ${unit.useRt("lithrt_trap")}(ptr ${unit.cText("lith_trap_oom", "out of memory")}, i1 false)
  ret void
}`);
}
