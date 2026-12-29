function thrower(k: number): number {
  if (k > 2) throw new Error('big ' + k);
  return k * 2;
}
function fin(k: number): string {
  let s = '';
  try {
    s += 't';
    if (k === 1) return s + 'R';
    thrower(k);
    s += 'u';
  } finally {
    s += 'F';
  }
  return s;
}
function finRet(k: number): number {
  let x = 1;
  try {
    x = 2;
    return x;          // the value is taken before the finally changes x
  } finally {
    x = 3;
    if (k > 5) return 99;
  }
}
function loops(n: number): string {
  let out = '';
  outer: for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      try {
        if (j === 1) continue;
        if (i === 2 && j === 2) break outer;
        if (i === 3) break;
        out += i + '' + j;
      } finally {
        out += ';';
      }
    }
    out += '|';
  }
  return out;
}
function nested(k: number): string {
  let s = '';
  try {
    try {
      s += '1';
      thrower(k);
      s += '2';
    } catch (e) {
      s += 'c1';
      if (k > 3) throw new Error('re');
    } finally {
      s += 'f1';
    }
    s += '3';
  } catch (e2) {
    s += 'c2:' + (e2 as Error).message;
  } finally {
    s += 'f2';
  }
  return s;
}
function rethrow(k: number): string {
  try {
    try {
      thrower(k);
      return 'ok';
    } finally {
      console.log('inner finally', k);
    }
  } catch (e) {
    return 'caught ' + (e as Error).message;
  }
}
function retThrough(k: number): number {
  let r = 0;
  for (let i = 0; i < 5; i++) {
    try {
      try {
        if (i === k) return i * 100 + r;
        r += i;
      } finally {
        r += 1000;
      }
    } finally {
      r += 1;
    }
  }
  return r;
}
function onlyThrow(k: number): string {
  try {
    if (k > 0) throw new Error('x');
    return 'none';
  } catch (e) {
    throw new Error('wrapped ' + (e as Error).message);
  }
}
function whileTrue(): number {
  let i = 0;
  while (true) {
    try {
      i++;
      if (i > 3) break;
    } catch (e) {
      i = -1;
    }
  }
  return i;
}
for (let k = 0; k < 7; k++) {
  let fk = '';
  try { fk = fin(k); } catch (e) { fk = 'E:' + (e as Error).message; }
  console.log(fk, finRet(k), nested(k), rethrow(k), retThrough(k));
}
console.log(loops(5), whileTrue());
try { console.log(onlyThrow(0)); console.log(onlyThrow(1)); } catch (e) { console.log('outer', (e as Error).message); }
export {};
