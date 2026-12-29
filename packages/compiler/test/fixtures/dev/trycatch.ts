// try / catch / finally: throwing non-Error values, propagation across functions, finally runs on every exit (normal / return / break / continue / exception),
// nested try, rethrow, and locals rewritten in try and read after catch (local slots of findEhSharedLocals)
function risky(n: number): number {
  if (n > 2) throw "too big";
  return n * 10;
}
function attempt(n: number): string {
  let state = "start";
  try {
    state = "trying";
    const v = risky(n);
    state = "done " + v;
  } catch (e) {
    return "caught " + e + " in " + state;
  }
  return state;
}
console.log(attempt(1), attempt(5));
const log: string[] = [];
function withFinally(n: number): number {
  try {
    if (n === 0) return 100;
    if (n === 1) throw "one";
    log.push("body " + n);
  } catch (e) {
    log.push("catch " + e);
    return 200;
  } finally {
    log.push("finally " + n);
  }
  return 300;
}
console.log(withFinally(0), withFinally(1), withFinally(2));
for (const line of log) console.log(line);
function loops(): number {
  let total = 0;
  for (let i = 0; i < 6; i++) {
    try {
      if (i === 1) continue;
      if (i === 4) break;
      total += i;
    } finally {
      total += 100;
    }
  }
  return total;
}
console.log(loops());
function nested(): string {
  let out = "";
  try {
    try {
      out += "a";
      throw 7;
    } finally {
      out += "b";
    }
  } catch (e) {
    out += "c" + e;
  }
  try {
    try {
      throw "x";
    } catch (e) {
      out += "d";
      throw "y" + e;
    }
  } catch (e) {
    out += e;
  }
  return out;
}
console.log(nested());
let counter = 0;
function bump(): void {
  counter++;
  if (counter % 2 === 0) throw counter;
}
for (let i = 0; i < 4; i++) {
  try {
    bump();
    console.log("ok", counter);
  } catch (e) {
    console.log("err", e);
  }
}
function finallyOverrides(): number {
  try {
    return 1;
  } finally {
    console.log("cleanup");
  }
}
console.log(finallyOverrides());
