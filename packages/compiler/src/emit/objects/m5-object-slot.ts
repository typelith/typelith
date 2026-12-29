// Named Object data slots. Deleted slots stay holes when the key is appended to ext.
import type { CodeGen } from "../functions/m5-codegen.ts";

export function guardObjectWrite(cg: CodeGen, obj: string): void {
  cg.guard(cg.writable(cg.typeFlags(obj)));
}

export function objectValueSlot(cg: CodeGen, p: string, self: string, name: string, value?: string): string {
  const old = cg.assign(`load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
  const hole = cg.assign(`icmp eq ${cg.codec.word} ${old}, ${cg.codec.hole}`);
  const ext = cg.newLabel("hole");
  const live = cg.newLabel("live");
  const done = cg.newLabel("slot");
  cg.line(`br i1 ${hole}, label %${ext}, label %${live}, !prof !0`);
  cg.startLabel(live);
  if (value !== undefined) {
    // Raw identity, not JS equality: +0/-0 and distinct equal strings
    // still replace the stored bits. A hole always takes the ext path.
    const same = cg.tmp();
    const replace = cg.newLabel("replace");
    cg.line(`${same} = icmp eq ${cg.codec.word} ${old}, ${value}`);
    cg.line(`br i1 ${same}, label %${done}, label %${replace}`);
    cg.startLabel(replace);
    cg.retain(value);
    cg.line(`store ${cg.codec.word} ${value}, ptr ${p}, align ${cg.codec.align}`);
    cg.release(old);
  }
  cg.line(`br label %${done}`);
  cg.startLabel(ext);
  const result = cg.tmp();
  const args = `ptr ${cg.heap()}, ${cg.codec.word} ${self}, ptr ${cg.unit.strConst(name)}`;
  if (value === undefined) {
    cg.line(`${result} = call ${cg.codec.word} ${cg.unit.useRt("lithrt_object_ext_get")}(${args})`);
  } else {
    cg.line(`${result} = call zeroext i1 ${cg.unit.useRt("lithrt_object_ext_set")}(${args}, ${cg.codec.word} ${value})`);
    cg.guard(result);
  }
  cg.continueAt(done);
  if (value !== undefined) return value;
  return cg.assign(`phi ${cg.codec.word} [ ${old}, %${live} ], [ ${result}, %${ext} ]`);
}
