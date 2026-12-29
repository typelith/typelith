// Folding module-level literal constants must not cross TDZ. Reads before initialization (through a hoisted function or a top-level closure) throw ReferenceError as usual,
// reads after initialization get the literal; the same for exported consts and constant expressions built from already folded constants.
function check(name: string, f: () => void): void {
  try {
    f();
    console.log(name, "no error");
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

function readLimit(): number { return LIMIT + 1; }
function readName(): string { return NAME + "!"; }
function readDerived(): number { return DERIVED * 2; }
function readFlag(): boolean { return !FLAG; }
function readNone(): boolean { return NONE === null; }

check("limit before", () => { console.log(readLimit()); });
check("name before", () => { console.log(readName()); });
check("derived before", () => { console.log(readDerived()); });
check("flag before", () => { console.log(readFlag()); });
check("none before", () => { console.log(readNone()); });

export const LIMIT = 64;
const NAME = "lith";
const DERIVED = LIMIT * 3 - 2;
const FLAG = true;
const NONE = null;

check("limit after", () => { console.log(readLimit()); });
check("name after", () => { console.log(readName()); });
check("derived after", () => { console.log(readDerived()); });
check("flag after", () => { console.log(readFlag()); });
check("none after", () => { console.log(readNone()); });

// hot loop over a folded constant after initialization
let sum = 0;
for (let i = 0; i < 1000; i++) sum += i % LIMIT + DERIVED;
console.log("sum", sum);
