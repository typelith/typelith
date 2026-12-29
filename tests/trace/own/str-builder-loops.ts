// Loops that only append to a string local (packages/compiler-core/src/mir/strbuilder.ts) and the near misses that
// must not be rewritten: every observation of the string must see the same text as in JS.
function basic(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += "x" + i;
  return s;
}

function prefixed(s: string, n: number): string {
  let i = 0;
  while (i < n) {
    s = s + String.fromCharCode(97 + (i % 26)) + `[${i}]`;
    i++;
  }
  return s;
}

function lengthInCond(): string {
  let s = "ab";
  while (s.length < 11) s += "cde";
  return s + "|" + s.length;
}

function lengthInBody(): string {
  let s = "";
  let total = 0;
  for (let i = 0; i < 5; i++) {
    s += "ab";
    total += s.length;
    if (s.length > 7) s += "!";
  }
  return s + total;
}

function nested(): string {
  let s = "<";
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (j === i) continue;
      s += i + ":" + j + ",";
    }
    s += ";";
  }
  return s + ">";
}

function innerOnly(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 3; i++) {
    let s = "";
    for (let j = 0; j <= i; j++) s += j;
    out.push(s);
  }
  return out;
}

function earlyExits(limit: number): string {
  let s = "";
  outer: for (let i = 0; i < 10; i++) {
    let t = "";
    for (let j = 0; j < 10; j++) {
      t += j;
      if (j === i) break;
      if (i + j > limit) break outer;
      s += "a"; // appended under a jump out of its inner loop
    }
    s += t + "/";
  }
  return s;
}

function returnInside(n: number): string {
  let s = "";
  for (let i = 0; i < 10; i++) {
    s += i;
    if (i === n) return "returned";
  }
  return s;
}

function returnsItself(n: number): string {
  let s = "";
  for (let i = 0; i < 10; i++) {
    s += i;
    if (i === n) return s; // a read: not rewritten
  }
  return s + "end";
}

function selfReference(): string {
  let s = "a";
  for (let i = 0; i < 3; i++) s += s;
  let t = "x";
  for (let i = 0; i < 3; i++) t = t + t.length + "-";
  let u = "y";
  for (let i = 0; i < 3; i++) u = "z" + u + "w";
  return s + " " + t + " " + u;
}

function readsInLoop(): string[] {
  const out: string[] = [];
  let s = "";
  for (let i = 0; i < 3; i++) {
    s += i;
    out.push(s);
  }
  return out;
}

function captured(): string {
  let s = "";
  const get = (): string => s;
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    s += i;
    seen.push(get());
  }
  return seen.join(",") + " " + s;
}

function capturedReadOnly(): string {
  const parts: (() => string)[] = [];
  let s = "";
  for (let i = 0; i < 3; i++) {
    s += i;
    const now = s;
    parts.push(() => now);
  }
  return parts.map((f) => f()).join(",");
}

function throwing(): string {
  let s = "";
  const boom = (i: number): string => {
    if (i === 2) throw new Error("boom " + i);
    return "b" + i;
  };
  try {
    for (let i = 0; i < 5; i++) s = s + "a" + boom(i);
  } catch (e) {
    s += "|" + (e as Error).message;
  }
  let t = "";
  for (let i = 0; i < 4; i++) {
    try {
      t = t + "a" + boom(i);
    } catch (e) {
      t += "!";
    }
  }
  return s + " " + t;
}

function switched(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    switch (i % 3) {
      case 0:
        s += "zero";
        break;
      case 1:
        s += "one";
        continue;
      default:
        s += "two";
    }
    s += ".";
  }
  return s;
}

function doWhile(): string {
  let s = "q";
  let i = 0;
  do {
    s += i++;
  } while (i < 3);
  return s;
}

function forUpdate(): string {
  let s = "";
  for (let i = 0; i < 3; i++, s += "u") s += i;
  return s;
}

function* generated(): Generator<string> {
  let s = "";
  for (let i = 0; i < 3; i++) {
    s += i;
    yield "step" + i;
  }
  yield s;
}

async function awaited(): Promise<string> {
  let s = "";
  for (let i = 0; i < 3; i++) {
    s += await Promise.resolve("v" + i);
  }
  return s;
}

function bigAndWide(): string {
  let s = "é";
  const piece = "0123456789abcdefghijklmnopqrstuvwxyz\u{1F600}";
  for (let i = 0; i < 2000; i++) s += piece;
  return s.length + ":" + s.charCodeAt(0) + ":" + s.slice(-3).length + ":" + s.indexOf("z", 100);
}

console.log(basic(0), basic(4), prefixed("p:", 3), lengthInCond(), lengthInBody());
console.log(nested(), innerOnly().join(" "), earlyExits(4));
console.log(returnInside(2), returnInside(20), returnsItself(2), returnsItself(20));
console.log(selfReference(), readsInLoop().join(" "), captured(), capturedReadOnly());
console.log(throwing(), switched(7), doWhile(), forUpdate());
console.log(Array.from(generated()).join(" "), bigAndWide());
void awaited().then((r) => console.log(r));

// Right-hand concat trees / template literals must keep conversions and calls in order.
function rightTree(): string {
  let order = "";
  function part(s: string): string { order += s; return s; }
  let s = "prefix";
  for (let i = 0; i < 3; i++) {
    s += part("a") + (part("b") + `${i}:${part("c")}`);
  }
  return s + "|" + order;
}
console.log(rightTree());
