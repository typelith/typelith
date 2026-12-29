// Ported to the Typelith subset from three.js r186. MIT, see LICENSE.
const _warned: Map<string, boolean> = new Map();

export function warn(...params: unknown[]): void {
	console.error("THREE.", ...params);
}

export function error(...params: unknown[]): void {
	console.error("THREE.", ...params);
}

export function warnOnce(...params: unknown[]): void {
	const message = params.join(" ");
	if (_warned.has(message)) return;
	_warned.set(message, true);
	warn(...params);
}

export type TypedArray = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

export function arrayNeedsUint32( array: number[] ): boolean {

	// assumes larger values usually on last

	for ( let i = array.length - 1; i >= 0; -- i ) {

		if ( array[ i ]! >= 65535 ) return true; // account for PRIMITIVE_RESTART_FIXED_INDEX, #24565

	}

	return false;

}

export function log(...params: unknown[]): void {
	console.log("THREE.", ...params);
}
