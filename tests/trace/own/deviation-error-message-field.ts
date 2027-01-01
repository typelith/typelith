// @deviation: #80 — A class that declares `message` or `cause` as a field has it at that place among the keys also when super() was given the value (V8 has it first then).
const keys = (...made: object[]): string => made.map((o) => Object.keys(o).join()).join(" | ");
class Message extends Error { code = 1; override message = "field"; more = 2; }
class Cause extends Error { code = 1; override cause: unknown = "field"; constructor(text?: string, options?: ErrorOptions) { super(text, options); this.name = "Cause"; } }
class Below extends Cause { override message = "below"; override cause: unknown = "below"; own = 1; }
// As in V8
console.log(keys(new Message(), new Cause(), new Below()), new Message().message, new Below().cause);
// V8 has `message` and `cause` before the others
console.log(keys(new Message("given"), new Cause("given", { cause: 1 }), new Below("given", { cause: 1 })), new Message("given").message);
console.log(JSON.stringify(new Message("given")));
export {};
