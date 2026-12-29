// A tiny stack-based virtual machine with an assembler, jumps and calls.
enum Op {
  Push,
  Pop,
  Add,
  Sub,
  Mul,
  Div,
  Dup,
  Swap,
  Jmp,
  Jz,
  Load,
  Store,
  Print,
  Call,
  Ret,
  Halt,
  Lt,
}
interface Instr {
  op: Op;
  arg: number;
}
function assemble(src: string): Instr[] {
  const labels = new Map<string, number>();
  const lines = src
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith(";"));
  let pc = 0;
  for (const l of lines) {
    if (l.endsWith(":")) labels.set(l.slice(0, -1), pc);
    else pc++;
  }
  const names = ["push", "pop", "add", "sub", "mul", "div", "dup", "swap", "jmp", "jz", "load", "store", "print", "call", "ret", "halt", "lt"];
  const out: Instr[] = [];
  for (const l of lines) {
    if (l.endsWith(":")) continue;
    const parts = l.split(" ");
    const op = names.indexOf(parts[0]!);
    if (op < 0) throw new Error(`bad op ${parts[0]}`);
    let arg = 0;
    const a = parts[1];
    if (a !== undefined) {
      const lbl = labels.get(a);
      arg = lbl !== undefined ? lbl : Number(a);
    }
    out.push({ op: op as Op, arg });
  }
  return out;
}
class VM {
  stack: number[] = [];
  frames: number[] = [];
  mem: number[] = [];
  out: string[] = [];
  steps = 0;
  constructor(private code: Instr[]) {
    for (let i = 0; i < 16; i++) this.mem.push(0);
  }
  private pop(): number {
    const v = this.stack.pop();
    if (v === undefined) throw new Error("stack underflow");
    return v;
  }
  run(): void {
    let pc = 0;
    for (;;) {
      const ins = this.code[pc];
      if (ins === undefined) throw new Error(`pc out of range: ${pc}`);
      this.steps++;
      pc++;
      switch (ins.op) {
        case Op.Push:
          this.stack.push(ins.arg);
          break;
        case Op.Pop:
          this.pop();
          break;
        case Op.Add: {
          const b = this.pop();
          this.stack.push(this.pop() + b);
          break;
        }
        case Op.Sub: {
          const b = this.pop();
          this.stack.push(this.pop() - b);
          break;
        }
        case Op.Mul: {
          const b = this.pop();
          this.stack.push(this.pop() * b);
          break;
        }
        case Op.Div: {
          const b = this.pop();
          this.stack.push(Math.trunc(this.pop() / b));
          break;
        }
        case Op.Lt: {
          const b = this.pop();
          this.stack.push(this.pop() < b ? 1 : 0);
          break;
        }
        case Op.Dup: {
          const v = this.pop();
          this.stack.push(v, v);
          break;
        }
        case Op.Swap: {
          const b = this.pop();
          const a = this.pop();
          this.stack.push(b, a);
          break;
        }
        case Op.Jmp:
          pc = ins.arg;
          break;
        case Op.Jz:
          if (this.pop() === 0) pc = ins.arg;
          break;
        case Op.Load:
          this.stack.push(this.mem[ins.arg]!);
          break;
        case Op.Store:
          this.mem[ins.arg] = this.pop();
          break;
        case Op.Print:
          this.out.push(String(this.pop()));
          break;
        case Op.Call:
          this.frames.push(pc);
          pc = ins.arg;
          break;
        case Op.Ret: {
          const r = this.frames.pop();
          if (r === undefined) throw new Error("return without call");
          pc = r;
          break;
        }
        case Op.Halt:
          return;
      }
    }
  }
}
const program = `
  ; print factorials 1..10 using a subroutine
  push 1
  store 0
loop:
  load 0
  push 11
  lt
  jz done
  load 0
  call fact
  print
  load 0
  push 1
  add
  store 0
  jmp loop
done:
  push 1000
  push 7
  div
  print
  halt
fact:
  ; n on stack -> n!
  store 1
  push 1
  store 2
floop:
  load 1
  jz fdone
  load 2
  load 1
  mul
  store 2
  load 1
  push 1
  sub
  store 1
  jmp floop
fdone:
  load 2
  ret
`;
const vm = new VM(assemble(program));
vm.run();
console.log(vm.out.join(" "));
console.log("steps", vm.steps, "stack", vm.stack.length);
try {
  new VM(assemble("pop\nhalt")).run();
} catch (e) {
  console.log(e instanceof Error ? e.message : "?");
}
