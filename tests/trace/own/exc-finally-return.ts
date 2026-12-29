// return inside finally overrides; finally in loops with break/continue.
function override(flag: boolean): number {
  try {
    console.log("try", flag);
    return 1;
  } finally {
    console.log("finally runs");
    if (flag) {
      return 2;
    }
  }
}
console.log(override(false), override(true));
function overrideThrow(): string {
  try {
    throw new Error("discarded");
  } finally {
    return "finally wins";
  }
}
console.log(overrideThrow());
function swallow(): string {
  try {
    throw new Error("lost");
  } catch (e) {
    return "from catch";
  } finally {
    console.log("cleanup");
  }
}
console.log(swallow());
let out = "";
for (let i = 0; i < 5; i++) {
  try {
    if (i === 1) continue;
    if (i === 3) break;
    out += `t${i}`;
  } finally {
    out += `f${i}`;
  }
}
console.log(out);
function nestedFinally(): string {
  let s = "";
  try {
    try {
      s += "a";
      return s;
    } finally {
      s += "b";
      console.log("inner finally", s);
    }
  } finally {
    s += "c";
    console.log("outer finally", s);
  }
}
console.log(nestedFinally());
function cancelledReturn(): number {
  try { return 1; } finally {
    while (true) {
      try { return 2; } finally { break; }
    }
  }
}
if (cancelledReturn() !== 1) throw new Error("inner break lost outer return");
