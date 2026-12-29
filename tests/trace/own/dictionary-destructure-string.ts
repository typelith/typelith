// String-key part of own/dictionary-destructure (Record<number, …> stays rejected, formal-roadmap category C).
function main(): void {
  const r: Record<string, number> = { z: 3, 10: 10, 2: 2, a: 1 };
  const { a, absent, b = 5, ...rest } = r;
  console.log(a, absent, b, JSON.stringify(rest), Object.keys(rest).join(','));
  rest.z = 30;
  delete rest[2];
  r.extra = 4;
  console.log(JSON.stringify(r), JSON.stringify(rest), rest === r);
  function f({ x = 7, a: alias, ...others }: Record<string, number>): void {
    console.log(x, alias, JSON.stringify(others));
  }
  f(r);
  let y: number | undefined = 0;
  let copy: Record<string, number> = {};
  const identity = ({ a: y, missing: y = 8, ...copy } = r);
  console.log(y, identity === r, JSON.stringify(copy));
  let order = '';
  function source(): Record<string, number> { order += 's'; return r; }
  function key(): string { order += 'k'; return 'missing'; }
  function fallback(): number { order += 'd'; r.late = 9; return 6; }
  const { [key()]: z = fallback(), [String(2)]: two, ...computedRest } = source();
  console.log(order, z, two, JSON.stringify(computedRest));
  const target = { value: 0 };
  function dest(): { value: number } { order += 't'; r.missing = 11; return target; }
  order = '';
  ({ [key()]: dest().value = fallback(), ...copy } = source());
  console.log(order, target.value, JSON.stringify(copy));
  const nested: Record<string, Record<string, number>> = { child: { x: 4 } };
  const { child: { x, absent: n = 12, ...tail } = {} } = nested;
  console.log(x, n, JSON.stringify(tail));
  const unions: Record<string, number | string | null> = { n: 1, s: 's', nil: null };
  const { n: un, s: us, nil = 'wrong', missing: um = 'default' } = unions;
  console.log(un, us, nil, um);
  let changing = r;
  const original = r;
  function switchSource(): number { changing = { a: 100 }; return 3; }
  ({ absent: y = switchSource(), a: y } = changing);
  console.log(changing === original, y);
  const refs: Record<string, { n: number }> = { same: { n: 1 } };
  const { same, ...shallow } = refs;
  const { ...allRefs } = refs;
  console.log(same === refs.same, Object.keys(shallow).length);
  console.log(allRefs.same === refs.same);
  allRefs.same!.n = 5;
  console.log(refs.same!.n);
  const defaults: Record<string, number | undefined> = { explicit: undefined, zero: 0 };
  const { explicit = 13, missing: missingDefault = 14, zero = 15 } = defaults;
  console.log(explicit, missingDefault, zero);
  let selected = 'a';
  function changeKey(): number { selected = 'z'; return 17; }
  const { [selected]: selectedValue, absent: changed = changeKey(), ...savedKeys } = r;
  console.log(selectedValue, changed, selected, JSON.stringify(savedKeys));
}
main();
