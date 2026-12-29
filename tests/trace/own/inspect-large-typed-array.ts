// @max-vm-mb 1500
// Showing a typed array reads the elements it prints, not all of them: an array of one slot per element would need 2 GB here.
const bytes = new Uint8Array(256 * 1024 * 1024);
bytes[99] = 7;
bytes[100] = 8;
console.log(bytes);
console.log({ a: { b: { c: { bytes } } } });
console.log(new Float64Array(101), new Int16Array(100));
