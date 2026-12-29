// reading or writing a module-level let / const (through a function) before its declaration runs throws ReferenceError, the same as JS TDZ.
function readX(): number { return x; }
function readS(): string { return s; }
function readU(): number { return u; }
function readC(): number[] { return c; }
function writeX(): void { x = 4; }
try { console.log(readX()); } catch (e) { console.log("x", e instanceof ReferenceError, e instanceof TypeError); }
try { console.log(readS()); } catch (e) { console.log("s", e instanceof ReferenceError, e instanceof TypeError); }
try { console.log(readC()); } catch (e) { console.log("c", e instanceof ReferenceError, e instanceof TypeError); }
try { writeX(); } catch (e) { console.log("wx", e instanceof ReferenceError, e instanceof TypeError); }
try { console.log(readU()); } catch (e) { console.log("u0", e instanceof ReferenceError, e instanceof TypeError); }
let x = 1;
const s = "str";
const c = [1, 2];
let u: number;
u = 3;
console.log(readX(), readS(), readU(), readC().length);
