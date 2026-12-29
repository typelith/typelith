// @deviation: #18, #20 — Dictionaries have no prototype; Reads are checked. JSON.parse<T> rejects arrays and values of the wrong type for Record<string, number>.
const r: Record<string, unknown> = {};
console.log(r['toString'], 'toString' in r);
r['__proto__'] = 4;
console.log(r['__proto__'], Object.keys(r).join(','));
const numbers: Record<string, number> = { ok: 3 };
const alias = numbers as unknown as Record<string, unknown>;
alias.bad = 'wrong';
try { console.log(numbers.bad); } catch (e) { console.log(e instanceof TypeError); }
try { JSON.parse<Record<string, number>>('{"x":"wrong"}'); } catch (e) { console.log(e instanceof TypeError); }
try { JSON.parse<Record<string, number>>('[]'); } catch (e) { console.log(e instanceof TypeError); }
const nested = JSON.parse<Record<string, { n: number }>>('{"x":{"n":3}}');
console.log(nested.x!.n);

const union: Record<string, string | number> = {};
const wide = union as unknown as Record<string, unknown>;
wide.bad = true;
try { console.log(union.bad); } catch (e) { console.log(e instanceof TypeError); }
