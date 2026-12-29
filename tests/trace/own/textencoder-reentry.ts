// Audit regression: array recursion protection must survive reentrant encode calls.
let calls = 0;
let input: unknown[] = [];
class ReentrantElement {
  toString(): string {
    calls++;
    if (calls > 3) return "guard";
    return new TextDecoder().decode(new TextEncoder().encode(input));
  }
}
input = [new ReentrantElement()];
const output = new TextEncoder().encode(input);
console.log(calls, output.length, new TextDecoder().decode(output));

let labelCalls = 0;
let labelInput: unknown[] = [];
class ReentrantLabel {
  toString(): string {
    labelCalls++;
    if (labelCalls > 3) return "guard";
    try { return new TextDecoder(labelInput).encoding; }
    catch (error) { return "label-error"; }
  }
}
labelInput = [new ReentrantLabel()];
console.log(new TextDecoder().decode(new TextEncoder().encode(labelInput)), labelCalls);
let joinCalls = 0;
let joinInput: unknown[] = [];
class ReentrantJoin {
  toString(): string {
    joinCalls++;
    if (joinCalls > 3) return "guard";
    return new Uint8Array([1,2]).join(joinInput);
  }
}
joinInput = [new ReentrantJoin()];
console.log(new TextDecoder().decode(new TextEncoder().encode(joinInput)), joinCalls);
let throwingInput: unknown[] = [];
let throwCalls = 0;
const sentinel = new Error("sentinel");
class ThrowingElement {
  toString(): string {
    throwCalls++;
    if (throwCalls < 4) new TextEncoder().encode(throwingInput);
    throw sentinel;
  }
}
throwingInput = [new ThrowingElement()];
try { new TextEncoder().encode(throwingInput); }
catch (error) { console.log("same error", error === sentinel, throwCalls); }
throwingInput[0] = 7;
console.log(new TextDecoder().decode(new TextEncoder().encode(throwingInput)));
const shared = [8];
console.log(new TextDecoder().decode(new TextEncoder().encode([shared, shared])));
