// Open iterators across rebuilds: compaction, shrink, growth and clear happen while iterators and
// forEach are at every kind of position; a position must keep pointing at the same next element.
function keysOf(m: Map<number, number>): string {
  return Array.from(m.keys()).join(",");
}

// compaction below and above the iterator's position
function compact(): void {
  const m = new Map<number, number>();
  for (let i = 0; i < 64; i++) m.set(i, i * 2);
  const it = m.keys();
  for (let i = 0; i < 20; i++) it.next();
  for (let i = 0; i < 60; i += 2) m.delete(i); // shrinks at least once
  let out = "";
  for (let r = it.next(); !r.done; r = it.next()) out += r.value + " ";
  console.log(out, keysOf(m));
  console.log(it.next().done, it.next().done);
}

// two iterators, different ages, several rebuilds between their steps
function severalRebuilds(): void {
  const s = new Set<number>();
  for (let i = 0; i < 40; i++) s.add(i);
  const a = s.values();
  a.next();
  for (let i = 0; i < 30; i++) s.delete(i);
  const b = s.values();
  b.next();
  for (let i = 100; i < 200; i++) s.add(i);
  for (let i = 100; i < 190; i++) s.delete(i);
  console.log(a.next().value, b.next().value);
  s.clear();
  s.add(7);
  s.add(8);
  console.log(a.next().value, b.next().value, a.next().value, b.next().value, a.next().done, b.next().done);
  s.add(9); // exhausted iterators stay exhausted
  console.log(a.next().done, b.next().done, Array.from(s).join(","));
}

// an element deleted and added again goes to the end, so a live iterator sees it again
function readd(): void {
  const m = new Map<string, number>();
  for (let i = 0; i < 6; i++) m.set("k" + i, i);
  const seen: string[] = [];
  let rounds = 0;
  for (const [k, v] of m) {
    seen.push(k + "=" + v);
    if (rounds < 12) {
      rounds++;
      m.delete(k);
      m.set(k, v + 10);
    }
    if (seen.length > 40) break;
  }
  console.log(seen.join(" "), m.size);
}

function forEachMutating(): void {
  const m = new Map<number, string>();
  for (let i = 0; i < 32; i++) m.set(i, "v" + i);
  const log: number[] = [];
  m.forEach((_v, k) => {
    log.push(k);
    if (k === 3) for (let i = 0; i < 28; i++) if (i !== 3) m.delete(i);
    if (k === 29) m.set(100, "x");
    if (k === 100) {
      m.clear();
      m.set(200, "y");
      m.set(201, "z");
    }
  });
  console.log(log.join(","), m.size);
  const s = new Set<number>();
  for (let i = 0; i < 10; i++) s.add(i);
  const seen: number[] = [];
  s.forEach((v) => {
    seen.push(v);
    if (v < 5) {
      s.delete(v + 1);
      s.add(v + 50);
    }
  });
  console.log(seen.join(","));
  try {
    s.forEach((v) => {
      if (v === 8) throw new Error("stop " + v);
    });
  } catch (e) {
    console.log((e as Error).message, s.size);
  }
}

// keys whose low bits are all the same, and the key kinds side by side
function hashing(): void {
  const m = new Map<unknown, number>();
  for (let i = 0; i < 500; i++) m.set(i * 65536, i);
  for (let i = 0; i < 500; i++) m.set(i * 4294967296, i + 1);
  for (let i = 0; i < 500; i += 3) m.delete(i * 65536);
  let sum = 0;
  for (let i = 0; i < 500; i++) sum += (m.get(i * 65536) ?? 1000) + (m.get(i * 4294967296) ?? 0);
  console.log(m.size, sum);
  const n = new Map<unknown, string>();
  const o = {};
  const f = (): void => {};
  const keys: unknown[] = [0, 1, "0", "1", "", true, false, null, undefined, NaN, Infinity, -Infinity, 1.5, -1.5, 2147483648, -2147483649, o, f];
  for (let i = 0; i < keys.length; i++) n.set(keys[i], "#" + i);
  let line = "";
  for (let i = 0; i < keys.length; i++) line += n.get(keys[i]) + " ";
  console.log(line, n.size, n.has(0 / 0), n.get("true"), n.has({}));
  for (let i = 0; i < keys.length; i += 2) n.delete(keys[i]);
  console.log(Array.from(n.values()).join(" "), n.has(1), n.has(0));
}

// shrink down to nothing and grow again, with an abandoned iterator around
function shrinkGrow(): void {
  const m = new Map<number, number>();
  const abandoned = m.entries();
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 1000; i++) m.set(i + r, i);
    for (let i = 999; i >= 0; i--) m.delete(i + r);
    console.log(m.size, Array.from(m.keys()).length);
  }
  console.log(abandoned.next().done);
  m.set(1, 2);
  console.log(abandoned.next().done, m.get(1));
}

compact();
severalRebuilds();
readd();
forEachMutating();
hashing();
shrinkGrow();
