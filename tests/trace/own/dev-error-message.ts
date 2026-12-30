// The message of an error that the runtime or a check throws is the same in every build: the place is no part of it.
function message(f: () => unknown): string { try { return `no error ${String(f())}`; } catch (e) { return (e as Error).message; } }
console.log(message(() => 1n / BigInt(0)));
console.log(message(() => 2n ** BigInt(-1)));
console.log(message(() => { const a = 1; return ((): number => early)(); }));
const early = 1;
const frozen: { a: number } = Object.freeze({ a: 1 });
console.log(message(() => { frozen.a = 2; }).includes("@"));
console.log(message(() => (null as unknown as { x: number }).x).includes("@"));
console.log(message(() => (("s" as unknown) as number[]).length + 1).includes("@"));
console.log(message(() => "x".repeat(-1)));
console.log(message(() => { const a: number[] = []; a.length = -1; }));
