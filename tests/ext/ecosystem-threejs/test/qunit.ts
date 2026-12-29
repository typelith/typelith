// Ported to the Typelith subset from three.js r186. MIT, see LICENSE.

function typedKind(v: unknown): number {
	if (v instanceof Float32Array) return 1;
	if (v instanceof Float64Array) return 2;
	if (v instanceof Uint8Array) return 3;
	if (v instanceof Uint16Array) return 4;
	if (v instanceof Uint32Array) return 5;
	if (v instanceof Int8Array) return 6;
	if (v instanceof Int16Array) return 7;
	if (v instanceof Int32Array) return 8;
	if (v instanceof Uint8ClampedArray) return 9;
	return 0;
}

function typedToArray(v: unknown): number[] {
	if (v instanceof Float32Array) return Array.from(v);
	if (v instanceof Float64Array) return Array.from(v);
	if (v instanceof Uint8Array) return Array.from(v);
	if (v instanceof Uint16Array) return Array.from(v);
	if (v instanceof Uint32Array) return Array.from(v);
	if (v instanceof Int8Array) return Array.from(v);
	if (v instanceof Int16Array) return Array.from(v);
	if (v instanceof Int32Array) return Array.from(v);
	if (v instanceof Uint8ClampedArray) return Array.from(v);
	return [];
}

function jsonOf(v: unknown): string {
	try {
		const s: string | undefined = JSON.stringify(v);
		return s === undefined ? "undefined" : s;
	} catch (e) {
		return "<unserializable>";
	}
}

function deepEq(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a === "number" && typeof b === "number") return a !== a && b !== b;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	const aa = Array.isArray(a);
	const ba = Array.isArray(b);
	if (aa || ba) {
		if (!(Array.isArray(a) && Array.isArray(b))) return false;
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (!deepEq(a[i], b[i])) return false;
		return true;
	}
	const ka = typedKind(a);
	const kb = typedKind(b);
	if (ka !== 0 || kb !== 0) {
		if (ka !== kb) return false;
		return deepEq(typedToArray(a), typedToArray(b));
	}
	const keysA = Object.keys(a).sort();
	const keysB = Object.keys(b).sort();
	if (keysA.length !== keysB.length) return false;
	for (let i = 0; i < keysA.length; i++) if (keysA[i] !== keysB[i]) return false;
	return canonOf(a) === canonOf(b);
}

function canon(v: unknown): string {
	if (Array.isArray(v)) {
		const p: string[] = [];
		for (const x of v) p.push(canon(x));
		return "[" + p.join(",") + "]";
	}
	if (typeof v === "object" && v !== null) {
		const r = v as Record<string, unknown>;
		const p: string[] = [];
		for (const k of Object.keys(r).sort()) p.push(jsonOf(k) + ":" + canon(r[k]));
		return "{" + p.join(",") + "}";
	}
	return jsonOf(v);
}

function canonOf(v: unknown): string {
	const s = jsonOf(v);
	if (s === "undefined" || s === "<unserializable>") return s;
	try {
		return canon(JSON.parse(s));
	} catch (e) {
		return s;
	}
}

function toNum(v: unknown): number {
	if (typeof v === "number") return v;
	if (typeof v === "boolean") return v ? 1 : 0;
	if (typeof v === "string") return v.trim() === "" ? 0 : Number(v);
	return NaN;
}

function looseEq(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	const an = a === null || a === undefined;
	const bn = b === null || b === undefined;
	if (an || bn) return an && bn;
	const ta = typeof a;
	const tb = typeof b;
	if (ta === tb) return false;
	if ((ta === "number" || ta === "string" || ta === "boolean") && (tb === "number" || tb === "string" || tb === "boolean")) return toNum(a) === toNum(b);
	return false;
}

function fmt(v: unknown): string {
	if (typeof v === "string") return jsonOf(v);
	if (typeof v === "number" || typeof v === "boolean" || v === undefined || v === null) return String(v);
	if (typeof v === "function") return "<function>";
	if (typedKind(v) !== 0) return "typed" + jsonOf(typedToArray(v));
	return jsonOf(v);
}

function errText(e: unknown): string {
	if (e instanceof Error) return e.name + ": " + e.message;
	return String(e);
}

export class Assert {

	total: number = 0;
	passed: number = 0;
	expected: number = - 1;
	failures: string[] = [];
	steps: string[] = [];

	pushResult(result: boolean, actual: unknown, expected: unknown, message: string | undefined, kind: string): void {

		this.total ++;
		if (result) {

			this.passed ++;

		} else {

			this.failures.push("#" + this.total + " " + kind + ": " + (message === undefined ? "" : message) + " | actual=" + fmt(actual) + " expected=" + fmt(expected));

		}

	}

	expect(n: number): void { this.expected = n; }

	ok(value: unknown, message?: string): void { this.pushResult(value ? true : false, value, true, message, "ok"); }

	notOk(value: unknown, message?: string): void { this.pushResult(value ? false : true, value, false, message, "notOk"); }

	success(message?: string): void { this.pushResult(true, undefined, undefined, message, "success"); }

	fail(message?: string): void { this.pushResult(false, undefined, undefined, message, "fail"); }

	strictEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(actual === expected, actual, expected, message, "strictEqual"); }

	notStrictEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(actual !== expected, actual, expected, message, "notStrictEqual"); }

	equal(actual: unknown, expected: unknown, message?: string): void { this.pushResult(looseEq(actual, expected), actual, expected, message, "equal"); }

	notEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(! looseEq(actual, expected), actual, expected, message, "notEqual"); }

	deepEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(deepEq(actual, expected), actual, expected, message, "deepEqual"); }

	notDeepEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(! deepEq(actual, expected), actual, expected, message, "notDeepEqual"); }

	propEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(deepEq(actual, expected), actual, expected, message, "propEqual"); }

	notPropEqual(actual: unknown, expected: unknown, message?: string): void { this.pushResult(! deepEq(actual, expected), actual, expected, message, "notPropEqual"); }

	numEqual(actual: number, expected: number, message?: string): void {

		const diff = Math.abs(actual - expected);
		this.pushResult(diff < 0.1, actual, expected, message === undefined ? actual + " should be equal to " + expected : message, "numEqual");

	}

	throws(fn: () => void, expected?: unknown, message?: string): void {

		let threw = false;
		let text = "";
		try {

			fn();

		} catch (e) {

			threw = true;
			text = errText(e);

		}

		const msg = message !== undefined ? message : (typeof expected === "string" ? expected : undefined);
		this.pushResult(threw, threw ? text : "<no exception>", "<an exception>", msg, "throws");

	}

	step(message: string): void {

		this.steps.push(message);
		this.pushResult(true, message, message, message, "step");

	}

	verifySteps(steps: string[], message?: string): void {

		this.pushResult(deepEq(this.steps, steps), this.steps, steps, message, "verifySteps");
		this.steps = [];

	}

}

const moduleStack: string[] = [];
const doneHooks: (() => void)[] = [];
let testsTotal = 0;
let testsPassed = 0;
let assertsTotal = 0;
let assertsPassed = 0;

export class QUnit {

	static module(name: string, fn?: () => void): void {

		if (fn === undefined) return;
		moduleStack.push(name);
		fn();
		moduleStack.pop();

	}

	static testDone(fn: () => void): void {

		doneHooks.push(fn);

	}

	static test(name: string, fn: (assert: Assert) => void): void {

		const assert = new Assert();
		const full = moduleStack.join(" > ") + " > " + name;
		let died = "";
		try {

			fn(assert);

		} catch (e) {

			died = errText(e);

		}

		for (const h of doneHooks) h();
		const extra: string[] = [];
		if (died !== "") extra.push("died: " + died);
		if (assert.expected >= 0 && assert.expected !== assert.total) extra.push("expected " + assert.expected + " assertions, ran " + assert.total);
		if (assert.total === 0 && assert.expected !== 0 && died === "") extra.push("no assertions");
		if (assert.steps.length > 0) extra.push("unverified steps");
		const ok = extra.length === 0 && assert.failures.length === 0;
		testsTotal ++;
		assertsTotal += assert.total;
		assertsPassed += assert.passed;
		if (ok) testsPassed ++;
		console.log((ok ? "ok   " : "FAIL ") + full + " (" + assert.passed + "/" + assert.total + ")");
		for (const f of assert.failures) console.log("    " + f);
		for (const x of extra) console.log("    " + x);

	}

	static skip(name: string, reason: string): void {

		console.log("skip " + moduleStack.join(" > ") + " > " + name + " -- " + reason);

	}

	static done(): void {

		console.log("# tests " + testsTotal + " pass " + testsPassed + " fail " + (testsTotal - testsPassed) + " | assertions " + assertsTotal + " pass " + assertsPassed + " fail " + (assertsTotal - assertsPassed));

	}

}
