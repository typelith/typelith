// String-key part of own/record-dictionary (Record<number, …> stays rejected, formal-roadmap category C).
// `r.missing! += 2` on an absent key is left out: lith checks the `!` assertion (R1 deviation, soundness.md).
function main(): void {
  const r: Record<string, number> = { z: 3, 10: 10, 2: 2 };
  console.log(r.missing, r['absent']);
  r['a'] = 4;
  r[1] = 1;
  r['2']! += 5;
  r.z!++;
  console.log(r[1], r['1'], r['2'], r.z, 'a' in r, 'missing' in r);
  console.log(Object.keys(r).join(','), Object.values(r).join(','), JSON.stringify(Object.entries(r)));
  console.log(delete r['a'], delete r['absent']);
  r.a = 9;
  let keys = '';
  for (const k in r) keys += k + ',';
  console.log(keys, JSON.stringify(r));
  console.log(r);
  let key = 'computed';
  const copy: { [k: string]: number } = { before: 1, [key]: 4, ...r, after: 8, z: 20 };
  console.log(JSON.stringify(copy));
  const parsed = JSON.parse<Record<string, { n: number }>>('{"b":{"n":2},"1":{"n":1},"a":{"n":3}}');
  console.log(JSON.stringify(parsed), parsed['a']!.n);
  const large: Record<string, number> = {};
  for (let i = 12; i >= 0; i--) large[i] = i;
  large.x = 30;
  console.log(large[10], 'x' in large);
  delete large[5];
  large[20] = 20;
  large[5] = 50;
  console.log(large[10], large[5], Object.keys(large).join(','));
  const snapshot: string[] = [];
  for (const k in large) {
    snapshot.push(k);
    if (k === '0') { delete large[1]; large.newKey = 1; }
  }
  console.log(snapshot.join(','));
  const headers = new Headers({ 'X-One': 'one', ['X-Two']: 'two' });
  console.log(headers.get('x-one'), headers.get('x-two'));
  const unions: Record<string, number | string | null> = { n: 1, s: 's', nil: null };
  console.log(unions.n, unions.s, unions.nil, unions.missing);
  const shape = { n: 1 };
  const refs: Record<string, { n: number }> = { same: shape };
  refs.same!.n = 8;
  console.log(shape.n, refs.same === shape);
  let calls = '';
  function object(): Record<string, number> { calls += 'o'; return r; }
  function keyOf(): string { calls += 'k'; return 'z'; }
  function rhs(): number { calls += 'v'; return 2; }
  object()[keyOf()]! += rhs();
  console.log(calls, r.z);
  r.absent ??= 42;
  console.log(r.absent);
}
main();
