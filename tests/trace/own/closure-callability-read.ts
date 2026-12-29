// Static function types do not prove that mutable reads contain callable values.
const box: { run: () => number } = { run: () => 7 };
const alias: { run: unknown } = box;
alias.run = 42;
try { console.log(box.run()); } catch (e) { console.log('method', (e as Error).name); }
const callbacks: (() => number)[] = [() => 3];
const values: unknown[] = callbacks;
values[0] = 42;
try { console.log(callbacks[0]!()); } catch (e) { console.log('array', (e as Error).name); }
function apply(f: () => number): number { return f(); }
console.log('checked', apply(() => 11));
